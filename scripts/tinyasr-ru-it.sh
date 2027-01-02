set -euo pipefail

dest="${AGC_HOME:-$HOME/.agents-control}/models/tinyasr-ru-it"
mkdir -p "$dest"
work=$(mktemp -d "$dest/.setup.XXXXXXXX")
trap 'rm -rf "$work"' EXIT

revision=bfb277bbb4f2f08145322b7a3a1025157b35396c
engine="$dest/osw-tinyasr"
stamp="$engine.build"
for file in "$engine" "$stamp" "$dest"/{en-ru-uk.tzf,silero_vad.onnx,tinylid.bin,tinypar.tpar}; do
  if [[ -e "$file" && ! -f "$file" ]]; then
    printf '%s: expected a regular file\n' "$file" >&2
    exit 1
  fi
done

fingerprint() {
  printf '%s ' "$revision"
  shasum -a 256 < "$1"
}

if [[ ! -x "$engine" || ! -f "$stamp" || "$(cat "$stamp")" != "$(fingerprint "$engine")" ]]; then
  cargo --version
  rustc --version
  git init -q "$work/osw"
  git -C "$work/osw" remote add origin https://github.com/Starmel/OpenSuperWhisper.git
  git -C "$work/osw" fetch -q --depth=1 --filter=blob:none origin "$revision"
  git -C "$work/osw" checkout -q FETCH_HEAD -- TinyASR Scripts/build-tinyasr.sh
  bash "$work/osw/Scripts/build-tinyasr.sh"
  engine="$work/osw/build/osw-tinyasr"
  fingerprint "$engine" > "$work/osw-tinyasr.build"
fi

download() {
  local name=$1 source=$2 checksum=$3
  if [[ -f "$dest/$name" ]] && printf '%s  %s\n' "$checksum" "$dest/$name" | shasum -a 256 -c - >/dev/null 2>&1; then
    return 0
  fi
  curl -fsSL --retry 2 -o "$work/$name.gz" "https://huggingface.co/$source/$name.gz"
  gzip -dc "$work/$name.gz" > "$work/$name"
  printf '%s  %s\n' "$checksum" "$work/$name" | shasum -a 256 -c -
  mv "$work/$name" "$dest/$name"
}

ru=alesha-pro/TinyASR-RU-IT/resolve/f485418f3326d2b9c07fa233f4f529b9678b3b40
base=TelegramMessenger/TinyASR/resolve/cff162d1ec1a8cd3bd18ad1ac893c5718f9a4f98/models
download en-ru-uk.tzf "$ru" 4edfacbfdcdc84450510b517172ef2244b6e1562eb85afbcb9e7c2ba3f05c8a8
download silero_vad.onnx "$base" f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31
download tinylid.bin "$base" fd4535843d26625a3267b5ca269e145007c62188da718672930bb409653e64bc
download tinypar.tpar "$base" 0a1d94dd4580a67ba3a38946ff66681e2640bf02e411604410a12b6103896ac9

"$engine" "$dest" 1 --inspect en-ru-uk.tzf | grep -Fx 'en-ru-uk.tzf:en,ru,uk'
if [[ -f "$work/osw-tinyasr.build" ]]; then
  mv "$engine" "$dest/osw-tinyasr"
  mv "$work/osw-tinyasr.build" "$stamp"
fi
printf '%s\n' "$dest"
