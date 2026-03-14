import os
import time
import json
import shutil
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

def generate_content_with_retry(model, content, max_retries=10, check_cancel_fn=None):
    """Retries generate_content with exponential backoff on 429 errors."""
    delay = 10 # Initial wait in seconds
    for i in range(max_retries):
        if check_cancel_fn and check_cancel_fn():
            raise Exception("Task cancelled during retry wait.")
            
        try:
            return model.generate_content(content)
        except exceptions.ResourceExhausted as e:
            print(f"⚠️ Quota exceeded (429). Retrying in {delay}s... (Attempt {i+1}/{max_retries})")
            # Sleep in small increments to remain responsive to cancellation
            for _ in range(delay):
                if check_cancel_fn and check_cancel_fn():
                    raise Exception("Task cancelled during retry wait.")
                time.sleep(1)
            delay *= 2 # Exponential backoff
        except Exception as e:
            if "429" in str(e):
                print(f"⚠️ 429 Error detected. Retrying in {delay}s... (Attempt {i+1}/{max_retries})")
                for _ in range(delay):
                    if check_cancel_fn and check_cancel_fn():
                        raise Exception("Task cancelled during retry wait.")
                    time.sleep(1)
                delay *= 2
            else:
                raise e
    raise Exception("Max retries reached. Quota still exceeded.")

def process_video_task(file_path, num_clips, task_id, api_key, custom_prompt=""):
    output_dir = f"outputs/{task_id}"
    os.makedirs(output_dir, exist_ok=True)
    compressed_path = f"uploads/{task_id}_proxy.mp4"
    
    def is_cancelled():
        return os.path.exists(os.path.join(output_dir, "cancelled.txt"))

    def cleanup():
        if os.path.exists(compressed_path):
            os.remove(compressed_path)
        # Clean up the output directory if it was cancelled
        if is_cancelled():
            try:
                # We keep cancelled.txt so the UI knows what happened, 
                # but we can remove partial clips
                for f in os.listdir(output_dir):
                    if f.endswith(".mp4") or f == "metadata.json":
                        os.remove(os.path.join(output_dir, f))
            except Exception as e:
                print(f"Cleanup error: {e}")

    try:
        if is_cancelled(): raise Exception("Cancelled")

        genai.configure(api_key=api_key)
        model_name = get_best_model()
        
        compress_video_for_analysis(file_path, compressed_path)
        if is_cancelled(): raise Exception("Cancelled")
        
        print("Uploading proxy to Gemini...")
        video_file = genai.upload_file(path=compressed_path)
        
        while video_file.state.name == "PROCESSING":
            if is_cancelled():
                genai.delete_file(video_file.name)
                raise Exception("Cancelled")
            time.sleep(3)
            video_file = genai.get_file(video_file.name)
            
        if video_file.state.name == "FAILED":
            raise Exception("Gemini video processing failed.")

        if is_cancelled():
            genai.delete_file(video_file.name)
            raise Exception("Cancelled")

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
        
        response = generate_content_with_retry(model, [video_file, prompt], check_cancel_fn=is_cancelled)
        
        raw_json = response.text.replace('```json', '').replace('```', '').strip()
        clips_data = json.loads(raw_json)
        
        results = []
        for clip in clips_data:
            if is_cancelled(): raise Exception("Cancelled")
            clip_name = f"clip_{clip['id']}.mp4"
            final_path = os.path.join(output_dir, clip_name)
            cut_video_precise(file_path, clip['start'], clip['end'], final_path)
            results.append({
                "filename": clip_name,
                "reason": clip['reason'],
                "start": clip['start'],
                "end": clip['end']
            })
            
        if is_cancelled(): raise Exception("Cancelled")

        with open(os.path.join(output_dir, "metadata.json"), "w") as f:
            json.dump(results, f, indent=4)
        with open(os.path.join(output_dir, "done.txt"), "w") as f:
            f.write("done")
            
        genai.delete_file(video_file.name)
        cleanup()

    except Exception as e:
        if str(e) == "Cancelled":
            print(f"Task {task_id} cancelled successfully.")
        else:
            print(f"Task failed: {e}")
            with open(os.path.join(output_dir, "error.txt"), "w") as f:
                f.write(str(e))
        cleanup()
