#!/bin/bash
set -e
M="mflux-generate-flux2 --model mflux-community/flux2-klein-4b-mflux-q4 --base-model flux2-klein-4b --steps 8 --width 2048 --height 1152"
S="oil painting, deep night blue and teal tones, warm golden lamplight, crisp confident brushstrokes, sharp architectural detail, rich impasto texture, high detail, museum masterpiece, centered composition, no text, no signature, no people"
$M --seed 81 --output bank_facade.png --prompt "a grand neoclassical bank building on Wall Street at night, tall marble columns and pediment, glowing golden windows, wet cobblestone street reflecting lamplight, old iron street lamps, moonlit clouds, $S"
$M --seed 82 --output bank_hall.png --prompt "the interior of a grand old bank hall at night, empty, marble floor, polished brass teller cages, green glass desk lamps glowing gold, tall arched windows showing a moonlit night sky, coffered ceiling, $S"
$M --seed 83 --output bank_vault.png --prompt "a massive round steel bank vault door standing open at night, warm golden light spilling out from inside the vault, brass bolts and gears, marble walls, dark blue shadows, $S"
