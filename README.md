<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="">

# Kyanite

**Desktop app for local AI chat and agents**

[Website](https://kyaniteapp.com) · [Download for Windows](https://github.com/itchala2/kyanite/releases/latest/download/Kyanite_x64-setup.exe)

</div>

![Kyanite, ready for a new chat](docs/start.png)

Kyanite runs AI models on your own PC. You can chat with them, or give them a folder and a job and let them work. It is free and open source, and needs no account.

## What it does

**Chat**
- Runs `.gguf` models with [llama.cpp](https://github.com/ggml-org/llama.cpp). Kyanite downloads the right build of llama.cpp for your graphics card, so there's nothing to set up.
- Finds and downloads models from Hugging Face, and tells you before you download whether one will run fast on your PC.
- Takes pictures, PDFs, Office files, code and more. Whether a model can see pictures depends on the model.
- Talk as well as type. Speech-to-text runs on your PC too, in English, and you can use a speech model of your own for other languages.
- Shows how much of a model is on your graphics card, and has switches that can make some models faster.
- Shows how full the model's memory is, and condenses a long chat by itself so it can go on.

![Asking a model to say "I am alive", and it does](docs/chat.png)

**Agents**
- Pick a folder and a model can read, write and change files in it, and run commands.
- It asks before it changes files or runs commands, until you tell it that it does not have to.
- What it changes in your files is shown, and can be undone.
- Tools from any [MCP](https://modelcontextprotocol.io) server, and skills (folders with a `SKILL.md`).

**Everything else**
- Use your models from other programs through an API that works like OpenAI's and Anthropic's. It is off until you switch it on.
- Add other engines, and Kyanite starts and stops them for you.
- Connect to models on another computer or an online service, if you want to.
- Presets, saved prompts, chats in their own windows, and colours to make it yours.

![The Appearance settings, with nine colours named after crystals](docs/appearance.png)

## Getting started

1. Download the file that ends in `setup.exe` from the [newest release](https://github.com/itchala2/kyanite/releases/latest) and open it.
2. Windows may say **"Windows protected your PC"**. That is because the app is not signed with a paid certificate. Click **More info**, then **Run anyway**.
3. Open Kyanite. It gets the engine that fits your PC by itself: 784 MB for NVIDIA cards, 31 MB for others.
4. Meanwhile, add the folder your models are in. If you have none yet, [Hugging Face](https://huggingface.co/models?library=gguf) has thousands. Pick a `.gguf` file that is smaller than your graphics card's memory, and it will run fast.

You need 64-bit Windows 10 or 11. A graphics card is not required, but without one only small models are quick enough.

The release also has a file that ends in `update.exe`. Kyanite uses that one to update itself, so you don't need it.

## Privacy

Your chats, files and settings stay on your PC, in the `.kyanite-core` folder in your user folder. There is no tracking. Kyanite goes online for:

- the engine, once, from llama.cpp's releases on GitHub
- finding and downloading models from Hugging Face, once you open Explore
- checking for a new version, which you can switch off in Settings > Updates
- services and tools you add yourself. These get what you or the model send them.

## Building it yourself

You need Windows, [Node.js](https://nodejs.org), [Rust](https://rustup.rs) and Microsoft's C++ build tools.

```
npm install
npm run tauri dev
```

`npm run tauri build -- --no-bundle` makes `src-tauri/target/release/kyanite.exe`. What each part is for is at the top of `src-tauri/src/lib.rs`.

## Contributing

Kyanite does not take code from others for now. If something is broken or you have an idea, please [open an issue](https://github.com/itchala2/kyanite/issues).

## License

[AGPL-3.0](LICENSE). You can use, study, change and share Kyanite. If you share a changed version, or let people use one over a network, you have to share its code under the same license.

The installer also has parts made by others, such as NVIDIA's Nemotron speech model and sherpa-onnx. They have their own licenses, which are in the `licences` folder where Kyanite is installed.
