from fastapi import FastAPI, UploadFile, File, Form, BackgroundTasks, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
import os
import uuid
import json
import shutil
import google.generativeai as genai
from video_processor import process_video_task, cut_video_precise, generate_content_with_retry, get_best_model

app = FastAPI(title="AIcut API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

UPLOAD_DIR = "uploads"
OUTPUT_DIR = "outputs"
os.makedirs(UPLOAD_DIR, exist_ok=True)
os.makedirs(OUTPUT_DIR, exist_ok=True)

@app.get("/upload/resume/{task_id}")
async def check_resume_status(task_id: str):
    chunk_dir = os.path.join(UPLOAD_DIR, f"{task_id}_chunks")
    if not os.path.exists(chunk_dir):
        return {"uploaded_chunks": []}
    chunks = []
    for f in os.listdir(chunk_dir):
        if f.startswith("chunk_"):
            try:
                chunks.append(int(f.split("_")[1]))
            except ValueError:
                pass
    return {"uploaded_chunks": sorted(chunks)}

@app.post("/upload/chunk")
async def upload_chunk(
    task_id: str = Form(...),
    chunk_index: int = Form(...),
    chunk: UploadFile = File(...)
):
    chunk_dir = os.path.join(UPLOAD_DIR, f"{task_id}_chunks")
    os.makedirs(chunk_dir, exist_ok=True)
    chunk_path = os.path.join(chunk_dir, f"chunk_{chunk_index}")
    
    try:
        with open(chunk_path, "wb") as buffer:
            shutil.copyfileobj(chunk.file, buffer)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Chunk save failed: {str(e)}")
    return {"status": "ok"}

@app.post("/upload/complete")
async def complete_upload(
    background_tasks: BackgroundTasks,
    task_id: str = Form(...),
    filename: str = Form(...),
    total_chunks: int = Form(...),
    num_clips: int = Form(3),
    api_key: str = Form(...),
    custom_prompt: str = Form("")
):
    chunk_dir = os.path.join(UPLOAD_DIR, f"{task_id}_chunks")
    file_extension = os.path.splitext(filename)[1]
    final_file_path = os.path.join(UPLOAD_DIR, f"{task_id}{file_extension}")
    
    if not os.path.exists(chunk_dir):
        raise HTTPException(status_code=400, detail="No chunks found for this task.")

    try:
        with open(final_file_path, "wb") as final_file:
            for i in range(total_chunks):
                chunk_path = os.path.join(chunk_dir, f"chunk_{i}")
                if not os.path.exists(chunk_path):
                    raise HTTPException(status_code=400, detail=f"Missing chunk {i}")
                with open(chunk_path, "rb") as c:
                    shutil.copyfileobj(c, final_file)
        shutil.rmtree(chunk_dir)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Merge failed: {str(e)}")

    background_tasks.add_task(process_video_task, final_file_path, num_clips, task_id, api_key, custom_prompt)
    return {"task_id": task_id, "message": "Video assembled and analysis in progress."}

@app.get("/status/{task_id}")
async def get_status(task_id: str):
    task_dir = os.path.join(OUTPUT_DIR, task_id)
    if os.path.exists(os.path.join(task_dir, "cancelled.txt")):
        return {"status": "cancelled"}
    if not os.path.exists(task_dir): return {"status": "pending"}
    if os.path.exists(os.path.join(task_dir, "error.txt")):
        with open(os.path.join(task_dir, "error.txt"), "r") as f:
            return {"status": "error", "message": f.read()}
    if os.path.exists(os.path.join(task_dir, "done.txt")):
        metadata_path = os.path.join(task_dir, "metadata.json")
        if os.path.exists(metadata_path):
            with open(metadata_path, "r") as f:
                clips = json.load(f)
            return {"status": "completed", "clips": clips}
    return {"status": "processing"}

@app.post("/cancel/{task_id}")
async def cancel_task(task_id: str):
    task_dir = os.path.join(OUTPUT_DIR, task_id)
    os.makedirs(task_dir, exist_ok=True)
    with open(os.path.join(task_dir, "cancelled.txt"), "w") as f:
        f.write("cancelled")
    
    # Also clean up any partial uploads
    chunk_dir = os.path.join(UPLOAD_DIR, f"{task_id}_chunks")
    if os.path.exists(chunk_dir):
        shutil.rmtree(chunk_dir)
        
    return {"status": "ok", "message": "Task marked for cancellation."}

@app.post("/recut/{task_id}/{clip_id}")
async def recut_clip(task_id: str, clip_id: int, start: str = Form(...), end: str = Form(...)):
    task_dir = os.path.join(OUTPUT_DIR, task_id)
    # Find the original upload to recut from
    original_file = None
    for f in os.listdir(UPLOAD_DIR):
        if f.startswith(task_id) and not f.endswith("_proxy.mp4"):
            original_file = os.path.join(UPLOAD_DIR, f)
            break
    
    if not original_file:
        raise HTTPException(status_code=404, detail="Original video source not found.")

    output_path = os.path.join(task_dir, f"clip_{clip_id}.mp4")
    try:
        cut_video_precise(original_file, start, end, output_path)
        # Update metadata
        meta_path = os.path.join(task_dir, "metadata.json")
        with open(meta_path, "r") as f:
            clips = json.load(f)
        for clip in clips:
            if clip['filename'] == f"clip_{clip_id}.mp4":
                clip['start'] = start
                clip['end'] = end
        with open(meta_path, "w") as f:
            json.dump(clips, f, indent=4)
        return {"status": "success", "message": "Clip updated."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/transcribe/{task_id}/{clip_id}")
async def transcribe_clip(task_id: str, clip_id: int, api_key: str = Form(...)):
    task_dir = os.path.join(OUTPUT_DIR, task_id)
    clip_path = os.path.join(task_dir, f"clip_{clip_id}.mp4")
    
    if not os.path.exists(clip_path):
        raise HTTPException(status_code=404, detail="Clip not found.")

    try:
        # Configure Gemini with the user's API key
        genai.configure(api_key=api_key)

        # 1. Upload clip to Gemini for transcription
        video_file = genai.upload_file(path=clip_path)
        while video_file.state.name == "PROCESSING":
            import time
            time.sleep(2)
            video_file = genai.get_file(video_file.name)

        # 2. Transcribe using Bulgarian context
        model_name = get_best_model()
        model = genai.GenerativeModel(model_name)
        prompt = """
        Transcribe the dialogue in this Bulgarian video. 
        Return ONLY a raw JSON list of subtitle objects with 'start', 'end' (in seconds, e.g. 1.5) and 'text'.
        Focus on accuracy for Bulgarian speech.
        Example: [{"start": 0.0, "end": 2.5, "text": "Здравейте всички!"}]
        """
        response = generate_content_with_retry(model, [video_file, prompt])
        raw_json = response.text.replace('```json', '').replace('```', '').strip()
        subtitles = json.loads(raw_json)
        
        genai.delete_file(video_file.name)
        return {"subtitles": subtitles}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/download/{task_id}/{filename}")
async def download_clip(task_id: str, filename: str):
    file_path = os.path.join(OUTPUT_DIR, task_id, filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(file_path, media_type="video/mp4", filename=filename)

app.mount("/", StaticFiles(directory="../frontend", html=True), name="frontend")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
