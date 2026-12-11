# Read Sparrow — Model Fallback Branch

This orphan branch holds pinned, Apache-2.0 voice model backups served via
`raw.githubusercontent.com/M-Bekheet/read-sparrow/models/...` when Hugging Face is unreachable.

- `kitten-2-nano-0843ae6/`: `KittenML/kitten-tts-2-nano` at `0843ae614780b04e4260c91b601e374c4b81250d`
- `kitten-2-mini-8e89ae2/`: `KittenML/kitten-tts-2-mini` at `8e89ae2a718ee4bb893c67d67657e520e6112faf`

Every file is verified by pinned byte size and SHA-256 in `src/engine/download.ts` on `main`.
