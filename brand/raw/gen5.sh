M="--model mflux-community/flux2-klein-4b-mflux-q4 --base-model flux2-klein-4b --steps 6"
g(){ [ -f "$1.png" ] || mflux-generate-flux2 $M --seed $2 --width $3 --height $4 --output "$1.png" --prompt "$5" ; }
N="oil painting nocturne in the style of James McNeill Whistler, the Manhattan skyline seen across a calm harbor at night, deep blue and teal tones, a few warm golden lit windows, soft gold reflections on the water, a pale moon, misty atmosphere, thin translucent layers of paint, quiet, elegant, museum masterpiece, no text"
g nocturne_a 71 1536 864 "$N"
g nocturne_b 72 1536 864 "$N, the skyline low on the horizon, wide sky"
g nocturne_c 73 1536 864 "$N, warm gold glow from the city, a lone boat with a lantern"
g nightsky 74 1536 864 "oil painting of a deep blue night sky full of small soft stars and faint gold mist, Whistler nocturne style, thin translucent paint layers, no land, no moon, quiet, elegant"
g moon 75 1024 1024 "a single pale gold crescent moon painted in oil, soft glowing edge, isolated on a pure black background, centered, minimal"
