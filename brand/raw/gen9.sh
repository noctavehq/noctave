#!/bin/bash
# Banner concept A refined: four distinct desk objects, full clock dial in the sky.
set -e
cd "$(dirname "$0")"
M="mflux-generate-flux2 --model mflux-community/flux2-klein-4b-mflux-q4 --base-model flux2-klein-4b --steps 8 --width 2304 --height 768"
S="wide panoramic oil painting, deep midnight navy blue palette with polished brass and warm gold light, crisp confident brushstrokes, sharp detail, rich impasto texture, museum masterpiece, cinematic, plain smooth frieze, no text, no letters, no inscriptions, no numbers, no signature, no people"
P="a long low neoclassical marble colonnade at midnight seen straight on, four open bays between columns, each bay lit from above and holding one different glowing brass object: in the first bay a tall hourglass with golden sand, in the second bay an antique balance scale with two hanging brass pans, in the third bay a round steel and brass vault door, in the fourth bay a heavy hanging chain with a large padlock, high above the colonnade a complete round engraved brass clock dial with guilloche rings floats in the starry sky like a moon, with clear night sky above it, $S"
$M --seed 94 --output banner_a2.png --prompt "$P"
$M --seed 97 --output banner_a3.png --prompt "$P"
