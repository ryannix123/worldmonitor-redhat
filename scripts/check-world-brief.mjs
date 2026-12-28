// Run inside the dashboard container by scripts/check-world-brief.sh (do not paste).
// Why is a story missing from the world brief? Prints the brief's top stories
// (news:insights:v1) and the ranked story pool behind them
// (news:insights:v1:pool) with importance scores and source counts, then where
// stories matching TOPIC (default: cuba|havana) rank. Prints no keys.
const topic = new RegExp(process.env.TOPIC || "cuba|havana", "i");
const base = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN;
async function get(key) {
  const res = await fetch(`${base}/get/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${token}` } });
  const { result } = await res.json();
  if (result == null) return null;
  const v = JSON.parse(result);
  return v && v.data && (v.data.topStories || v.data.stories) ? v.data : v;
}
const row = (s) => {
  const score = s.effectiveImportanceScore ?? s.importanceScore;
  return `${score == null ? '     -' : Number(score).toFixed(1).padStart(6)} src=${s.sourceCount ?? '?'} pub=${s.uniqueSourceCount ?? '?'} corr=${s.corroborationSourceCount ?? '?'}  ${String(s.primaryTitle || s.title || '').slice(0, 95)}`;
};
const ins = await get('news:insights:v1');
const pool = await get('news:insights:v1:pool');
console.log(`== top stories (brief generated ${ins?.generatedAt})`);
(ins?.topStories || []).forEach((s, i) => console.log(String(i + 1).padStart(3), row(s)));
const st = pool?.stories || [];
console.log(`== story pool: ${st.length} stories, top 12`);
st.slice(0, 12).forEach((s, i) => console.log(String(i + 1).padStart(3), row(s)));
const cuba = st.map((s, i) => [i, s]).filter(([, s]) => topic.test(String(s.primaryTitle || s.title || '')));
console.log(`== stories matching ${topic} in pool: ${cuba.length}`);
cuba.slice(0, 10).forEach(([i, s]) => console.log(String(i + 1).padStart(3), row(s)));
