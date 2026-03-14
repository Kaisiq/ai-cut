import os
import time
import json
import ffmpeg
import google.generativeai as genai
from google.api_core import exceptions

def get_best_model():
    """Dynamically finds the best available 'flash' model to avoid quota/404 issues."""
    try:
        models = [m.name for m in genai.list_models() if 'generateContent' in m.supported_generation_methods]
        priorities = [
            "models/gemini-1.5-flash",
            "models/gemini-flash-latest",
            "models/gemini-1.5-flash-8b",
            "models/gemini-2.0-flash",
        ]
        for p in priorities:
            if p in models:
                return p
        for m in models:
            if "flash" in m.lower():
                return m
        return "gemini-1.5-flash"
    except Exception:
        return "gemini-1.5-flash"

def compress_video_for_analysis(input_path, output_path):
    """Compresses video for cost-effective AI analysis."""
    print(f"Generating low-res proxy for analysis: {input_path}")
    try:
        (
            ffmpeg
            .input(input_path)
            .output(output_path, vf='scale=-2:240', vcodec='libx264', crf=35, preset='ultrafast', acodec='aac', audio_bitrate='48k')
            .overwrite_output()
            .run(quiet=True)
        )
    except ffmpeg.Error as e:
        print(f"FFmpeg error during compression: {e.stderr.decode()}")
        raise

def cut_video_precise(input_path, start_time, end_time, output_path):
    """Precise cut of the original high-quality video."""
    print(f"Cutting high-quality clip: {start_time} to {end_time}")
    try:
        (
            ffmpeg
            .input(input_path, ss=start_time, to=end_time)
            .output(output_path, vcodec='libx264', crf=23, acodec='aac')
            .overwrite_output()
            .run(quiet=True)
        )
    except ffmpeg.Error as e:
        print(f"FFmpeg error during cutting: {e.stderr.decode()}")
        raise

def generate_content_with_retry(model, content, max_retries=10):
    """Retries generate_content with exponential backoff on 429 errors."""
    delay = 10 # Initial wait in seconds
    for i in range(max_retries):
        try:
            return model.generate_content(content)
        except exceptions.ResourceExhausted as e:
            print(f"⚠️ Quota exceeded (429). Retrying in {delay}s... (Attempt {i+1}/{max_retries})")
            time.sleep(delay)
            delay *= 2 # Exponential backoff
        except Exception as e:
            # Handle other transient errors similarly if needed
            if "429" in str(e):
                print(f"⚠️ 429 Error detected. Retrying in {delay}s... (Attempt {i+1}/{max_retries})")
                time.sleep(delay)
                delay *= 2
            else:
                raise e
    raise Exception("Max retries reached. Quota still exceeded.")

def process_video_task(file_path, num_clips, task_id, api_key, custom_prompt=""):
    output_dir = f"outputs/{task_id}"
    os.makedirs(output_dir, exist_ok=True)
    compressed_path = f"uploads/{task_id}_proxy.mp4"
    
    try:
        genai.configure(api_key=api_key)
        model_name = get_best_model()
        compress_video_for_analysis(file_path, compressed_path)
        
        print("Uploading proxy to Gemini...")
        video_file = genai.upload_file(path=compressed_path)
        
        while video_file.state.name == "PROCESSING":
            time.sleep(3)
            video_file = genai.get_file(video_file.name)
            
        if video_file.state.name == "FAILED":
            raise Exception("Gemini video processing failed.")

        print(f"Analyzing content with {model_name} (with retry logic)...")
        model = genai.GenerativeModel(model_name)
        
        custom_instructions = f"\nUser Instructions: {custom_prompt}\n" if custom_prompt else ""
        prompt = f"""
        Analyze this Bulgarian video. Identify the top {num_clips} most engaging segments for social media.{custom_instructions}
        Criteria:
        - HIGH ENGAGEMENT: Funny, emotional, or educational moments.
        - UNIQUENESS: Clips must not overlap by more than 50%.
        - DURATION: 5s to 60s.
        - LANGUAGE: Bulgarian.

        OUTPUT FORMAT: Return ONLY a raw JSON list. No markdown.
        [{{ "id": 1, "start": "HH:MM:SS", "end": "HH:MM:SS", "reason": "concise reason in English" }}]
        """
        
        # Using the new retry wrapper
        response = generate_content_with_retry(model, [video_file, prompt])
        
        raw_json = response.text.replace('```json', '').replace('```', '').strip()
        clips_data = json.loads(raw_json)
        
        results = []
        for clip in clips_data:
            clip_name = f"clip_{clip['id']}.mp4"
            final_path = os.path.join(output_dir, clip_name)
            cut_video_precise(file_path, clip['start'], clip['end'], final_path)
            results.append({
                "filename": clip_name,
                "reason": clip['reason'],
                "start": clip['start'],
                "end": clip['end']
            })
            
        with open(os.path.join(output_dir, "metadata.json"), "w") as f:
            json.dump(results, f, indent=4)
        with open(os.path.join(output_dir, "done.txt"), "w") as f:
            f.write("done")
            
        genai.delete_file(video_file.name)
        if os.path.exists(compressed_path):
            os.remove(compressed_path)

    except Exception as e:
        print(f"Task failed: {e}")
        with open(os.path.join(output_dir, "error.txt"), "w") as f:
            f.write(str(e))
        if os.path.exists(compressed_path):
            os.remove(compressed_path)
