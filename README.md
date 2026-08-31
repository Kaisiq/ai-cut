# AI-cut

AI-cut turns a longer video into short, shareable clips. It uses Google Gemini to find the most engaging moments, then cuts the original video on your own machine. You can adjust each clip's start and end time, download the clips, and generate subtitles.

## Who is this for?

Anyone who wants to make clips from a video without sending the whole workflow through a hosted editing service. AI-cut is especially set up for Bulgarian-language videos, but you can try it with other languages too.

## What you need

Before starting, install:

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows or Mac), or Docker Engine (Linux)
- [Git](https://git-scm.com/downloads)
- A free or paid [Google Gemini API key](https://aistudio.google.com/app/apikey)

> Your video is sent to Google Gemini for AI analysis and subtitle generation. The actual clipping happens on the computer or server where you run AI-cut.

## Run AI-cut on your computer

1. Open **Terminal** (Mac/Linux) or **PowerShell** (Windows).
2. Download the project:

   ```bash
   git clone https://github.com/Kaisiq/ai-cut.git
   cd ai-cut
   ```

   If you downloaded a ZIP file instead, extract it, open a terminal in the extracted `ai-cut` folder, and continue at step 3.

3. Start AI-cut:

   ```bash
   docker compose up --build -d
   ```

   The first start may take a few minutes while Docker downloads what it needs.

4. Open [http://localhost:6789](http://localhost:6789) in your web browser.
5. Open **Settings** in AI-cut, paste your Gemini API key, and save it.
6. Upload a video, choose how many clips you want, then click **Analyze Video**.

Your uploads and completed clips stay in the `backend/uploads` and `backend/outputs` folders, so they survive restarts.

## Get a Gemini API key

1. Go to [Google AI Studio](https://aistudio.google.com/app/apikey) and sign in with a Google account.
2. Click **Create API key**.
3. Copy the new key. It looks like a long line of letters and numbers.
4. In AI-cut, open **Settings**, paste the key into **Gemini API Key**, and click **Save**.

The key is saved in your browser on the device you are using. Never post it in a screenshot, public chat, or GitHub issue. Google may require you to set up billing depending on your usage.

## Run it on a server

Use the same steps above on a Linux server with Docker installed. After starting it, open:

```
http://YOUR-SERVER-IP:6789
```

For example, if your server IP is `203.0.113.10`, visit `http://203.0.113.10:6789`.

### Important before making it public

AI-cut has **no sign-in or access control**. Anyone who can open its address can upload videos and use the server's storage and processing power. Do not expose port `6789` directly to the internet unless you add protection in front of it, such as a VPN, Cloudflare Access, or a reverse proxy with authentication.

## Everyday commands

Run these inside the `ai-cut` folder:

```bash
# Stop AI-cut
docker compose down

# Start it again later
docker compose up -d

# See logs if something goes wrong
docker compose logs -f
```

## Updating

If you cloned the project with Git, run:

```bash
git pull
docker compose up --build -d
```

## Troubleshooting

**The page does not open**  
Make sure Docker Desktop is running, then run `docker compose ps`. If the service is not listed as running, use `docker compose logs -f` to see the error.

**"Please provide your Gemini API Key"**  
Open Settings in AI-cut, paste a key from Google AI Studio, and save it.

**Video processing takes a long time**  
This depends on the video's size and length, your server's CPU, and how long Gemini takes to analyze the video. Keep the browser open until the result appears.
