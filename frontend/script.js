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
const spinner = document.getElementById('spinner');
const activeSession = document.getElementById('activeSession');
const clearSessionBtn = document.getElementById('clearSessionBtn');

const cancelBtn = document.getElementById('cancelBtn');
const cancelModal = document.getElementById('cancelModal');
const confirmCancelBtn = document.getElementById('confirmCancelBtn');
const closeCancelModalBtn = document.getElementById('closeCancelModalBtn');

const openSettingsBtn = document.getElementById('openSettingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const apiKeyInput = document.getElementById('apiKeyInput');
const customPrompt = document.getElementById('customPrompt');

// Load settings
apiKeyInput.value = localStorage.getItem('gemini_api_key') || '';
numClipsInput.value = localStorage.getItem('lastNumClips') || '3';
customPrompt.value = localStorage.getItem('lastCustomPrompt') || '';

numClipsInput.onchange = () => localStorage.setItem('lastNumClips', numClipsInput.value);
customPrompt.oninput = () => localStorage.setItem('lastCustomPrompt', customPrompt.value);

openSettingsBtn.onclick = () => settingsModal.style.display = 'block';
closeSettingsBtn.onclick = () => settingsModal.style.display = 'none';
saveSettingsBtn.onclick = () => {
    localStorage.setItem('gemini_api_key', apiKeyInput.value.trim());
    settingsModal.style.display = 'none';
};

let currentTaskId = null;
let currentClips = [];
let abortUpload = false;
let pollInterval = null;

// Persistence: Check for existing task on load
window.addEventListener('DOMContentLoaded', () => {
    const savedTaskId = localStorage.getItem('currentTaskId');
    const savedFilename = localStorage.getItem('currentFilename');
    const isUploading = localStorage.getItem('uploadInProgress') === 'true';

    if (savedTaskId) {
        currentTaskId = savedTaskId;
        if (isUploading) {
            showActiveSessionBanner(`Upload interrupted: ${savedFilename}. Please select the file again to resume.`);
            statusEl.textContent = "Upload interrupted. Select the same file to continue.";
        } else {
            showActiveSessionBanner(`Ongoing session: ${savedFilename}`);
            startPolling(currentTaskId);
        }
    }
});

function showActiveSessionBanner(text) {
    activeSession.style.display = 'flex';
    if (text) {
        activeSession.querySelector('span').textContent = text;
    }
}

function hideActiveSessionBanner() {
    activeSession.style.display = 'none';
}

clearSessionBtn.onclick = () => {
    resetAppState();
};

function resetAppState() {
    if (pollInterval) clearInterval(pollInterval);
    localStorage.removeItem('currentTaskId');
    localStorage.removeItem('currentFilename');
    localStorage.removeItem('uploadInProgress');
    currentTaskId = null;
    hideActiveSessionBanner();
    statusEl.textContent = "Ready to process";
    resultsDiv.style.display = 'none';
    progressContainer.style.display = 'none';
    spinner.style.display = 'none';
    cancelBtn.style.display = 'none';
    uploadBtn.disabled = false;
    dropZone.style.display = 'block';
    abortUpload = true;
}

// Cancel Logic
cancelBtn.onclick = () => cancelModal.style.display = 'block';
closeCancelModalBtn.onclick = () => cancelModal.style.display = 'none';

confirmCancelBtn.onclick = async () => {
    cancelModal.style.display = 'none';
    if (currentTaskId) {
        try {
            await fetch(`/cancel/${currentTaskId}`, { method: 'POST' });
        } catch (e) {
            console.error("Failed to notify server of cancellation", e);
        }
    }
    resetAppState();
};

dropZone.addEventListener('click', (e) => {
    if (e.target.tagName.toLowerCase() !== 'textarea' && e.target.tagName.toLowerCase() !== 'input' && e.target.tagName.toLowerCase() !== 'button') {
        fileInput.click();
    }
});

fileInput.addEventListener('change', () => {
    if (fileInput.files.length) {
        const file = fileInput.files[0];
        statusEl.textContent = `Selected: ${file.name}`;
        
        const savedFilename = localStorage.getItem('currentFilename');
        const isUploading = localStorage.getItem('uploadInProgress') === 'true';
        if (isUploading && file.name === savedFilename) {
             performUpload(file);
        }
    }
});

uploadBtn.addEventListener('click', () => {
    const file = fileInput.files[0];
    if (!file) { alert("Please select a video file."); return; }
    performUpload(file);
});

async function performUpload(file) {
    const apiKey = localStorage.getItem('gemini_api_key');
    if (!apiKey) {
        settingsModal.style.display = 'block';
        alert("Please provide your Gemini API Key in the settings first.");
        return;
    }
    
    abortUpload = false;
    uploadBtn.disabled = true;
    cancelBtn.style.display = 'inline-block';
    progressContainer.style.display = 'block';
    progressBar.style.width = '0%';
    
    const rawId = `${file.name}-${file.size}-${file.lastModified}`;
    const taskId = btoa(encodeURIComponent(rawId)).replace(/[^a-zA-Z0-9]/g, '').substring(0, 32);
    
    currentTaskId = taskId;
    localStorage.setItem('currentTaskId', taskId);
    localStorage.setItem('currentFilename', file.name);
    localStorage.setItem('uploadInProgress', 'true');
    showActiveSessionBanner(`Uploading: ${file.name}...`);

    const chunkSize = 5 * 1024 * 1024;
    const totalChunks = Math.ceil(file.size / chunkSize);
    
    statusEl.textContent = "Checking upload status...";
    let uploadedChunks = [];
    try {
        const res = await fetch(`/upload/resume/${taskId}`);
        const data = await res.json();
        uploadedChunks = data.uploaded_chunks || [];
    } catch (e) {
        console.warn("Could not fetch resume status");
    }

    for (let i = 0; i < totalChunks; i++) {
        if (abortUpload) return;
        
        if (uploadedChunks.includes(i)) {
            updateProgress(i + 1, totalChunks);
            continue;
        }
        
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, file.size);
        const chunk = file.slice(start, end);
        
        let success = false;
        let retries = 3;
        
        while (!success && retries > 0 && !abortUpload) {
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
                    statusEl.textContent = "Upload failed. Check your connection.";
                    uploadBtn.disabled = false;
                    return;
                }
                statusEl.textContent = `Retrying part ${i + 1}... (${retries} retries)`;
                await new Promise(r => setTimeout(r, 2000));
            }
        }
        updateProgress(i + 1, totalChunks);
    }

    if (abortUpload) return;

    statusEl.textContent = "Assembling video on server...";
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
        
        localStorage.setItem('uploadInProgress', 'false');
        showActiveSessionBanner(`Analyzing: ${file.name}`);
        startPolling(currentTaskId);
    } catch (e) {
        statusEl.textContent = "Failed to assemble video: " + e.message;
        uploadBtn.disabled = false;
    }
}

function updateProgress(uploaded, total) {
    const percent = Math.round((uploaded / total) * 100);
    progressBar.style.width = `${percent}%`;
}

function startPolling(taskId) {
    statusEl.textContent = "Checking status...";
    spinner.style.display = 'block';
    cancelBtn.style.display = 'inline-block';
    uploadBtn.disabled = true;
    dropZone.style.display = 'none';
    
    if (pollInterval) clearInterval(pollInterval);
    
    const checkStatus = async () => {
        try {
            const res = await fetch(`/status/${taskId}`);
            if (!res.ok) {
                 if (res.status === 404) {
                    resetAppState();
                    statusEl.textContent = "Session not found.";
                 }
                 return;
            }
            const data = await res.json();
            if (data.status === 'completed') {
                clearInterval(pollInterval);
                spinner.style.display = 'none';
                cancelBtn.style.display = 'none';
                currentClips = data.clips;
                displayResults(taskId, data.clips);
                hideActiveSessionBanner();
            } else if (data.status === 'cancelled') {
                resetAppState();
                statusEl.textContent = "Task was cancelled.";
            } else if (data.status === 'error') {
                clearInterval(pollInterval);
                spinner.style.display = 'none';
                cancelBtn.style.display = 'none';
                statusEl.textContent = `Error: ${data.message}`;
                uploadBtn.disabled = false;
                dropZone.style.display = 'block';
                hideActiveSessionBanner();
                localStorage.removeItem('currentTaskId');
                localStorage.removeItem('uploadInProgress');
            } else if (data.status === 'processing') {
                statusEl.textContent = "AI is analyzing the video... This may take a few minutes.";
            } else if (data.status === 'pending') {
                statusEl.textContent = "Waiting for server to start processing...";
            }
        } catch (e) {
            console.error("Polling error:", e);
        }
    };

    checkStatus();
    pollInterval = setInterval(checkStatus, 5000);
}

function displayResults(taskId, clips) {
    statusEl.textContent = "Processing complete!";
    progressBar.style.width = '100%';
    progressContainer.style.display = 'block';
    resultsDiv.style.display = "block";
    uploadBtn.disabled = false;
    cancelBtn.style.display = 'none';
    dropZone.style.display = 'none';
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
