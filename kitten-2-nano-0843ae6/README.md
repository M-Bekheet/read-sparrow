# Kitten TTS 2 nano (backup copy)

These four files are an unmodified copy of the voice model used by Read Sparrow:
[KittenML/kitten-tts-2-nano](https://huggingface.co/KittenML/kitten-tts-2-nano) at revision
`0843ae614780b04e4260c91b601e374c4b81250d`, by KittenML, licensed under the Apache License 2.0
(`LICENSE` in this folder).

The extension downloads them at run time, after the user agrees: from Hugging Face first, and from
this folder (through `raw.githubusercontent.com`) only when that fails. They are not part of any
extension package or of the AMO source archive. Whichever host serves them, a file is accepted only
if its size and SHA-256 match the values pinned in `src/engine/download.ts` (`MODEL_FILES`); a unit
test (`tests/download.test.ts`) checks that these files match those values.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `kitten_tts_2_nano_en.onnx` | 17364795 | `3a63a18b3f5cb1dbd99d7f53cb60fdb995e23a21e98d21f9f32d378668dab98e` |
| `voices_en.npz` | 5224846 | `8dd673489b0130f23dd32d8c8b7cd49cf454cad029eaa6f0cd8c0f386c374e3e` |
| `kitten_tts_2_nano_es.onnx` | 17364795 | `7efddfea453df71990aa8f89ba2cebb9d2e5cdba87175055cbb6af5e1079e9fa` |
| `voices_es.npz` | 2089950 | `e88542f65387a9b00700ba0b65361ac6329cfc35a97386a6cd232267f8e50052` |

The files are stored as ordinary Git blobs, not Git LFS: raw URLs to LFS files return a pointer
file instead of the content. The extension addresses them on the `main` branch, so they must stay
at this path there.
