# Promptreel

A website where people type an idea and get a finished video, made by **your own computer**. No AI subscriptions, no API keys, no accounts with AI companies.

- **The website** runs on your Cloudflare account: pages, accounts, credits, the queue, finished videos.
- **Your PC** makes the videos. It calls the website and asks for work. Nothing on your PC is open to the internet, so no tunnel and no router settings are needed.

```
visitor ──> website (Cloudflare Workers, D1 database, KV or R2 storage)
                 ▲  asks for work, reports progress, sends the MP4
                 │
          your PC: Qwen3 writes ▸ Kokoro speaks ▸ Z-Image or DreamShaper paints ▸ FFmpeg assembles
```

## Put the website online (no PC needed)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Led-myplace/Ai-film-studio/tree/main/videomaker/web)

1. Press the button and sign in to Cloudflare (a free account is enough). Cloudflare copies the website into a new repository of yours and creates the database and the storage.
2. For **SETUP_CODE**, make up a secret phrase of at least 12 characters. Leave **Protect with Cloudflare Access** off if other people should be able to open the website. Then deploy.
3. Open `/setup` on the new address, type the same phrase and make your owner account. The first person with the phrase becomes the owner, so keep it private.

Until a PC is connected, visitors can look around, sign up and order videos. The website says that the AI computer is offline, and the videos wait in the queue.

From a command line, `cd web && npm ci && npm run build && npx wrangler deploy && npx wrangler secret put SETUP_CODE` does the same.

## Connect your PC (Windows)

1. On the website, open **Admin** and press **Make a connection code**.
2. Download this repository (green **Code** button, **Download ZIP**) and unzip it to a folder that you will keep.
3. Open the `videomaker` folder and double-click **install.bat**. If Windows warns about an unknown publisher, choose **More info**, **Run anyway**.
4. Answer the questions and paste the connection code when it asks for it. Done.

After that, **start.bat** starts it, or let it start with Windows. The page http://127.0.0.1:7870 on the PC shows what it is doing. To update, download the new version and run `install.bat` again: models, settings and accounts are kept.

### What the PC needs

| | Basic pictures | High-quality pictures |
| --- | --- | --- |
| Model | DreamShaper 8 with LCM | Z-Image Turbo |
| Graphics card | 4 GB NVIDIA or AMD, or none | NVIDIA or AMD with 8 GB, or 6 GB with 32 GB of memory |
| Memory | 8 GB (16 GB is better) | 16 GB |
| Disk during install | about 29 GB | about 39 GB |

Moving characters need an NVIDIA or AMD card with 6 GB, 16 GB of memory (32 GB is better) and 13 GB more disk space.

The installer looks at the PC and picks the right set. Without a graphics card it still works, but slowly: count on 10 to 40 minutes for a 30-second video.

To install on another drive, run `setx PROMPTREEL_HOME D:\Promptreel` in a Command Prompt first.

## What works in this version

The website works like a chat. You type what you want once, and the answer is the story, the cast, the screenplay and then the finished video. A next message changes that video, for example "make the ending happier" or "20 seconds, landscape". One prompt to a finished video: the AI chooses the story, cast, screenplay, look (8), voice (9), music, shape and length, and follows whatever the prompt says about them. Also word-by-word captions, generated music and background sounds, 9:16 / 16:9 / 1:1, 720p and 1080p, moving characters, live progress, cancel, download, video history, guests, accounts, credits with refunds, and an admin page (people, credits, limits, pause, PC status, log).

**How the videos are made:** each scene starts as an AI picture. With a graphics card of 6 GB or more, Wan 2.2 then makes a moving clip from it in which the character really moves. Without one, the camera moves over the still picture. The site says on every video which of the two it is.

Not built yet, and not shown on the site: your own picture to video, a timeline editor, and image, voice or subtitle tools on their own.

## Cost

Everything is inside Cloudflare's free allowances for a small site: 100,000 requests a day (the PC uses about 10,000), a 500 MB database and 1 GB of KV storage. Videos are kept for 14 days inside an 800 MB budget, and the oldest are removed first. Your PC keeps a copy of all of them in `Promptreel\videos`. On the free plan Cloudflare refuses requests over the limit; it does not bill you.

R2 storage holds more, but Cloudflare asks for a payment card to switch it on, so it is off. To use it, create a bucket and uncomment the `r2_buckets` lines in `web/wrangler.toml`.

## Models and licences

| Job | Model | Licence |
| --- | --- | --- |
| Script | Qwen3 4B | Apache 2.0 |
| Voice | Kokoro 82M | Apache 2.0 |
| Pictures | Z-Image Turbo | Apache 2.0 |
| Moving characters | Wan 2.2 TI2V 5B, FastWan | Apache 2.0 |
| Pictures (basic) | DreamShaper 8, LCM LoRA | CreativeML OpenRAIL-M, OpenRAIL++ (business use allowed, listed harmful uses forbidden) |

The programs that run them are ComfyUI (GPL-3.0), Ollama (MIT), FFmpeg (GPL) and eSpeak NG (GPL-3.0). They are downloaded from their makers, not included here. Downloads from Hugging Face are checked against its published SHA-256 fingerprints.

Being allowed to use a model does not give you rights to other people's characters or brands. "Thor and Ant-Man" belong to Marvel: do not publish or sell videos of them without permission.

## Security

- The PC signs in to the website with a random 320-bit token, which is the last part of the connection code. The website keeps only its hash; the PC keeps it in `Promptreel\config.json`. Keep that file private. A new code replaces the old one.
- ComfyUI, Ollama and the control page listen on 127.0.0.1 only.
- Passwords are stored as PBKDF2 hashes, sessions as hashes, and every change needs a CSRF token. Sign-in, sign-up and guest visits are rate limited. A video can be opened only by the person who ordered it and by the owner.
- Prompts for sexual or abusive content are refused by a word filter. It is simple and will not catch everything, so look at the admin page now and then.

## Development

```bash
cd web && npm ci && npm run check && npm test      # API tests in Cloudflare's local runtime
cd agent && pip install -r requirements.txt pytest && python -m pytest tests
python -m promptreel check                         # tries each real model once
python -m promptreel make "an idea"  seconds=15    # one video, without the website
```

On Linux, install ComfyUI and Ollama yourself and name them in `~/Promptreel/config.json` as `comfyPython`, `comfyMain` and `ollama`. `python -m promptreel setup` then does the rest.
