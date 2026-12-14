#!/bin/bash
# GitHub/X banner renders, 3:1, no text. Concepts: four-desk colonnade, two islands no bridge, orrery.
set -e
cd "$(dirname "$0")"
M="mflux-generate-flux2 --model mflux-community/flux2-klein-4b-mflux-q4 --base-model flux2-klein-4b --steps 8 --width 2304 --height 768"
S="wide panoramic oil painting, deep midnight navy blue palette with polished brass and warm gold light, crisp confident brushstrokes, sharp detail, rich impasto texture, museum masterpiece, cinematic, no text, no letters, no numbers, no signature, no people"
$M --seed 91 --output banner_a.png --prompt "a monumental neoclassical bank colonnade at midnight with four open bays between marble columns, in each bay floats a glowing brass mechanism: a giant hourglass, a balance scale, a round vault door, a heavy chain with a padlock, above them an enormous engraved brass clock dial with intricate guilloche rings fills the night sky like a moon, $S"
$M --seed 92 --output banner_b.png --prompt "a small neoclassical marble bank temple with four glowing golden windows standing on a calm dark sea at night between two rocky islands, fine golden threads of light run from the temple across the water to both islands, no bridge, a huge pale moon engraved with fine guilloche patterns, stars reflected in the still water, $S"
$M --seed 93 --output banner_c.png --prompt "a marble neoclassical bank temple at the center of a giant brass orrery at night, four large engraved brass armillary rings orbit around the temple, each ring carrying a small glowing golden sphere, intricate guilloche engraving on the rings, deep starry night sky, $S"
