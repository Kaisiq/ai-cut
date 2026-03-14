const statusEl = document.getElementById('status');
const progressBar = document.getElementById('progressBar');
const progressContainer = document.getElementById('progressContainer');
const resultsDiv = document.getElementById('results');
const clipsContainer = document.getElementById('clipsContainer');
const fileInput = document.getElementById('fileInput');
const dropZone = document.getElementById('dropZone');
const uploadBtn = document.getElementById('uploadBtn');
const numClipsInput = document.getElementById('numClips');
const downloadAllBtn = document.getElementById('downloadAllBtn');
const subtitleModal = document.getElementById('subtitleModal');
const subtitleList = document.getElementById('subtitleList');
const closeModal = document.getElementById('closeModal');

const openSettingsBtn = document.getElementById('openSettingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const apiKeyInput = document.getElementById('apiKeyInput');
const customPrompt = document.getElementById('customPrompt');

apiKeyInput.value = localStorage.getItem('gemini_api_key') || '';

openSettingsBtn.onclick = () => settingsModal.style.display = 'block';
closeSettingsBtn.onclick = () => settingsModal.style.display = 'none';
saveSettingsBtn.onclick = () => {
    localStorage.setItem('gemini_api_key', apiKeyInput.value.trim());
    settingsModal.style.display = 'none';
};

let currentTaskId = null;
let currentClips = [];

dropZone.addEventListener('click', (e) => {
    if (e.target.tagName.toLowerCase() !== 'textarea' && e.target.tagName.toLowerCase() !== 'input' && e.target.tagName.toLowerCase() !== 'button') {
        fileInput.click();
    }
});
fileInput.addEventListener('change', () => { if (fileInput.files.length) statusEl.textContent = `Selected: ${fileInput.files[0].name}`; });

uploadBtn.addEventListener('click', async () => {
    const apiKey = localStorage.getItem('gemini_api_key');
    if (!apiKey) {
        settingsModal.style.display = 'block';
        alert("Please provide your Gemini API Key in the settings first.");
        return;
    }
    const file = fileInput.files[0];
    if (!file) { alert("Please select a video file."); return; }
    
    uploadBtn.disabled = true;
    progressContainer.style.display = 'block';
    progressBar.style.width = '0%';
    
    // Create a stable task ID based on file metadata so we can resume
    const rawId = `${file.name}-${file.size}-${file.lastModified}`;
    const taskId = btoa(encodeURIComponent(rawId)).replace(/[^a-zA-Z0-9]/g, '').substring(0, 32);
    
    const chunkSize = 5 * 1024 * 1024; // 5MB chunks
    const totalChunks = Math.ceil(file.size / chunkSize);
    
    // 1. Check resume status
    statusEl.textContent = "Checking upload status...";
    let uploadedChunks = [];
    try {
        const res = await fetch(`/upload/resume/${taskId}`);
        const data = await res.json();
        uploadedChunks = data.uploaded_chunks || [];
    } catch (e) {
        console.warn("Could not fetch resume status, starting from scratch.");
    }

    // 2. Upload missing chunks
    for (let i = 0; i < totalChunks; i++) {
        if (uploadedChunks.includes(i)) {
            updateProgress(i + 1, totalChunks);
            continue;
        }
        
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, file.size);
        const chunk = file.slice(start, end);
        
        let success = false;
        let retries = 3;
        
        while (!success && retries > 0) {
            try {
                const formData = new FormData();
                formData.append('task_id', taskId);
                formData.append('chunk_index', i);
                formData.append('chunk', chunk);
                
                statusEl.textContent = `Uploading part ${i + 1} of ${totalChunks}...`;
                const chunkRes = await fetch('/upload/chunk', { method: 'POST', body: formData });
                if (!chunkRes.ok) throw new Error("Chunk upload failed");
                success = true;
            } catch (e) {
                retries--;
                if (retries === 0) {
                    statusEl.textContent = "Upload failed. Check your connection and try again (it will resume where it left off).";
                    uploadBtn.disabled = false;
                    return;
                }
                statusEl.textContent = `Retrying part ${i + 1}... (${retries} attempts left)`;
                await new Promise(r => setTimeout(r, 2000)); // wait 2s before retry
            }
        }
        updateProgress(i + 1, totalChunks);
    }

    // 3. Complete upload
    statusEl.textContent = "Assembling video on server... (Please wait)";
    try {
        const completeData = new FormData();
        completeData.append('task_id', taskId);
        completeData.append('filename', file.name);
        completeData.append('total_chunks', totalChunks);
        completeData.append('num_clips', numClipsInput.value);
        completeData.append('api_key', apiKey);
        completeData.append('custom_prompt', customPrompt.value.trim());

        const res = await fetch('/upload/complete', { method: 'POST', body: completeData });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Merge failed");
        
        currentTaskId = data.task_id;
        startPolling(currentTaskId);
    } catch (e) {
        statusEl.textContent = "Failed to assemble video: " + e.message;
        uploadBtn.disabled = false;
    }
});

function updateProgress(uploaded, total) {
    const percent = Math.round((uploaded / total) * 100);
    progressBar.style.width = `${percent}%`;
}

function startPolling(taskId) {
    statusEl.textContent = "Analyzing Bulgarian content...";
    const poll = setInterval(async () => {
        const res = await fetch(`/status/${taskId}`);
        const data = await res.json();
        if (data.status === 'completed') {
            clearInterval(poll);
            currentClips = data.clips;
            displayResults(taskId, data.clips);
        } else if (data.status === 'error') {
            clearInterval(poll);
            statusEl.textContent = `Error: ${data.message}`;
        }
    }, 5000);
}

function displayResults(taskId, clips) {
    statusEl.textContent = "Processing complete!";
    progressBar.style.width = '100%';
    resultsDiv.style.display = "block";
    uploadBtn.disabled = false;
    clipsContainer.innerHTML = "";
    clips.forEach(clip => {
        const clipId = clip.filename.split('_')[1].split('.')[0];
        const card = document.createElement('div');
        card.className = "clip-card";
        const videoUrl = `/download/${taskId}/${clip.filename}`;
        card.innerHTML = `
            <video controls src="${videoUrl}#t=0.1" id="video-${clipId}"></video>
            <div class="clip-info">
                <div class="time-edit">
                    <input type="text" value="${clip.start}" id="start-${clipId}"> to 
                    <input type="text" value="${clip.end}" id="end-${clipId}">
                    <button class="btn-primary btn-small" onclick="updateClip('${taskId}', ${clipId})">Update</button>
                </div>
                <p class="clip-reason">${clip.reason}</p>
                <div class="clip-actions">
                    <a href="${videoUrl}" download class="btn-success btn-small" style="text-decoration:none">Download</a>
                    <button class="btn-secondary btn-small" onclick="generateSubtitles('${taskId}', ${clipId})">Generate Subtitles</button>
                </div>
            </div>
        `;
        clipsContainer.appendChild(card);
    });
}

async function updateClip(taskId, clipId) {
    const start = document.getElementById(`start-${clipId}`).value;
    const end = document.getElementById(`end-${clipId}`).value;
    statusEl.textContent = `Updating clip ${clipId}...`;
    const formData = new FormData();
    formData.append('start', start);
    formData.append('end', end);
    const res = await fetch(`/recut/${taskId}/${clipId}`, { method: 'POST', body: formData });
    if (res.ok) {
        statusEl.textContent = `Clip ${clipId} updated successfully.`;
        const video = document.getElementById(`video-${clipId}`);
        video.src = `/download/${taskId}/clip_${clipId}.mp4?v=${Date.now()}`;
    }
}

async function generateSubtitles(taskId, clipId) {
    const apiKey = localStorage.getItem('gemini_api_key');
    if (!apiKey) {
        settingsModal.style.display = 'block';
        alert("Please provide your Gemini API Key in the settings first.");
        return;
    }
    statusEl.textContent = "AI is transcribing Bulgarian dialogue...";
    const formData = new FormData();
    formData.append('api_key', apiKey);
    
    try {
        const res = await fetch(`/transcribe/${taskId}/${clipId}`, { method: 'POST', body: formData });
        const data = await res.json();
        if (res.ok && data.subtitles) {
            showSubtitleModal(data.subtitles);
        } else {
            statusEl.textContent = "Transcription failed: " + (data.detail || "Unknown error");
        }
    } catch (error) {
        statusEl.textContent = "Transcription request failed.";
    }
}

function showSubtitleModal(subtitles) {
    subtitleList.innerHTML = "";
    subtitles.forEach((sub, index) => {
        const item = document.createElement('div');
        item.className = "sub-item";
        item.innerHTML = `
            <div class="time-meta">${sub.start.toFixed(1)}s - ${sub.end.toFixed(1)}s</div>
            <input type="text" value="${sub.text}" class="sub-text-input">
        `;
        subtitleList.appendChild(item);
    });
    subtitleModal.style.display = "block";
}

closeModal.onclick = () => { subtitleModal.style.display = "none"; };

downloadAllBtn.onclick = async () => {
    const zip = new JSZip();
    statusEl.textContent = "Preparing ZIP archive...";
    for (const clip of currentClips) {
        const res = await fetch(`/download/${currentTaskId}/${clip.filename}`);
        const blob = await res.blob();
        zip.file(clip.filename, blob);
    }
    const content = await zip.generateAsync({ type: "blob" });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(content);
    link.download = "aicut_highlights.zip";
    link.click();
    statusEl.textContent = "ZIP downloaded!";
};
