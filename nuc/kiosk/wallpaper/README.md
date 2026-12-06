# Wall background

`purdue-nrotc.png` (3840×2160) is an original emblem drawn for this kit by
`make_wallpaper.py`: a fouled anchor, crossed sabres, a compass rose and a rope
ring in Purdue's palette (Boilermaker Gold `#CFB991`, black, Steel, Dust). It
uses no official university, Navy or Marine Corps insignia.

Regenerate (needs the Archivo Black, Montserrat and Inter fonts and `rsvg-convert`):

```bash
python3 make_wallpaper.py purdue-nrotc.svg
rsvg-convert -w 3840 -h 2160 purdue-nrotc.svg -o purdue-nrotc.png
```

Use a different image: `sudo KIOSK_WALLPAPER=/path/to/image.png WM_USER=sadmin ./kiosk/setup-kiosk.sh`
