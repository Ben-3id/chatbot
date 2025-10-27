// State
let currentView = 'chat';
let isDarkTheme = localStorage.getItem('theme') === 'dark';
let config = null;
let messages = [];
let subjects = [];
let currentConversationId = null;
let isProcessing = false;
let retryCount = 0;
const MAX_RETRIES = 3;

// Media Recording State
let mediaRecorder = null;
let recordedChunks = [];
let recordingStartTime = null;
let recordingTimer = null;
let isRecording = false;

// DOM Elements
const body = document.body;
const navButtons = document.querySelectorAll('.nav-btn');
const views = document.querySelectorAll('.view');
const messageInput = document.getElementById('message-input');
const sendBtn = document.getElementById('send-btn');
const messagesContainer = document.getElementById('messages');
const themeToggle = document.getElementById('theme-toggle');
const themeIcon = document.getElementById('theme-icon');
const themeToggleIcon = document.getElementById('theme-toggle-icon');
const themeStatus = document.getElementById('theme-status');
const voiceBtn = document.getElementById('voice-btn');
const imageBtn = document.getElementById('image-btn');
const previewArea = document.getElementById('preview-area');
const voiceIndicator = document.getElementById('voice-indicator');
const voiceTime = document.getElementById('voice-time');
const addSubjectBtn = document.getElementById('add-subject-btn');
const subjectsList = document.getElementById('subjects-list');
const systemPrompt = document.getElementById('system-prompt');
const charCount = document.getElementById('char-count');
const resetBtn = document.getElementById('reset-btn');
const saveBtn = document.getElementById('save-btn');

// Navigation
navButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        const view = btn.dataset.view;
        switchView(view);
        
        navButtons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
    });
});

function switchView(view) {
    currentView = view;
    views.forEach(v => v.classList.remove('active'));
    document.getElementById(`${view}-view`).classList.add('active');
}
function formatMessage(text) {
    marked.setOptions({
        breaks: true,
        highlight: function (code, lang) {
            if (hljs.getLanguage(lang)) {
                return hljs.highlight(code, { language: lang }).value;
            }
            return hljs.highlightAuto(code).value;
        }
    });

    // Convert markdown to HTML
    return marked.parse(text);
}

// Messages
function renderMessages() {
    messagesContainer.innerHTML = '';

    messages.forEach(message => {
        const messageDiv = document.createElement('div');
        messageDiv.className = `message ${message.sender}`;

        // Convert markdown text to HTML
        const formattedText = formatMessage(message.text);

        let attachmentHtml = '';
        if (message.attachment) {
            if (message.attachment.type === 'img') {
                attachmentHtml = `
                    <div class="message-attachment">
                        <img src="${message.attachment.url}" alt="Image">
                    </div>
                `;
            } else if (message.attachment.type === 'audio') {
                attachmentHtml = `
                    <div class="message-attachment">
                        <audio src="${message.attachment.url}" controls></audio>
                    </div>
                `;
            }
        }

        if (message.sender === 'bot') {
            messageDiv.innerHTML = `
                <div class="message-avatar">
                    <i data-lucide="message-circle"></i>
                </div>
                <div class="message-bubble">
                    <div class="message-text">${formattedText}</div>
                    ${attachmentHtml}
                    <p class="message-time">${message.timestamp}</p>
                </div>
            `;
        } else {
            messageDiv.innerHTML = `
                <div class="message-bubble">
                    <div class="message-text">${formattedText}</div>
                    ${attachmentHtml}
                    <p class="message-time">${message.timestamp}</p>
                </div>
            `;
        }

        messagesContainer.appendChild(messageDiv);
    });

    // Activate Lucide icons again
    lucide.createIcons();

    // Highlight code blocks
    hljs.highlightAll();

    // Scroll to bottom
    messagesContainer.parentElement.scrollTop = messagesContainer.parentElement.scrollHeight;
}


async function sendMessage(retry = false) {
    if (isProcessing) return;
    
    const text = messageInput.value.trim();
    const hasAttachment = previewArea.innerHTML.trim() !== '';
    
    if (!text && !hasAttachment) return;
    
    const apiKey = localStorage.getItem('google_api_key');
    if (!apiKey) {
        showNotification('Please enter your Google API key in the settings first!', 'error');
        switchView('settings');
        return;
    }
    
    isProcessing = true;
    updateUIState(true);
    
    const timestamp = new Date().toLocaleTimeString('en-US', { 
        hour: 'numeric', 
        minute: '2-digit' 
    });
    
    if (!retry) {
        // Add user message
        const messageContent = {
            id: messages.length + 1,
            text: text,
            sender: 'user',
            timestamp: timestamp
        };

        // Add attachment if present
        if (hasAttachment) {
            const preview = previewArea.querySelector('img, audio');
            if (preview) {
                messageContent.attachment = {
                    type: preview.tagName.toLowerCase(),
                    url: preview.src
                };
            }
        }
        
        messages.push(messageContent);
        messageInput.value = '';
        clearPreview();
        renderMessages();
    }
    
    try {
        // Show thinking message
        const thinkingId = messages.length + 1;
        messages.push({
            id: thinkingId,
            text: "Thinking...",
            sender: 'bot',
            timestamp: new Date().toLocaleTimeString('en-US', { 
                hour: 'numeric', 
                minute: '2-digit' 
            })
        });
        renderMessages();

        // Call the API
        const response = await fetch('http://localhost:5000/api/text-to-text', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({ 
                text: text,
                conversation_id: currentConversationId,
                safety: document.getElementById('safety').value
            })
        });
        
        const data = await response.json();
        
        // Remove thinking message
        messages = messages.filter(m => m.id !== thinkingId);
        
        if (response.status === 429) {
            showNotification('Rate limit exceeded. Please wait a moment before trying again.', 'warning');
            return;
        }
        
        if (response.status !== 200) {
            throw new Error(data.error || 'Unknown error occurred');
        }
        
        // Reset retry count on successful response
        retryCount = 0;
        
        const botTimestamp = new Date().toLocaleTimeString('en-US', { 
            hour: 'numeric', 
            minute: '2-digit' 
        });
        
        // Update conversation ID
        if (data.conversation_id) {
            currentConversationId = data.conversation_id;
        }
        
        messages.push({
            id: messages.length + 1,
            text: data.response,
            sender: 'bot',
            timestamp: botTimestamp
        });
        
        renderMessages();
    } catch (error) {
        console.error('Error:', error);
        
        // Handle retries
        if (!retry && retryCount < MAX_RETRIES) {
            retryCount++;
            showNotification(`Retrying... Attempt ${retryCount} of ${MAX_RETRIES}`, 'info');
            await new Promise(resolve => setTimeout(resolve, 1000 * retryCount)); // Exponential backoff
            isProcessing = false;
            return sendMessage(true);
        }
        
        // Show error message to user
        messages.push({
            id: messages.length + 1,
            text: "Sorry, there was an error processing your request. Please try again later.",
            sender: 'bot',
            timestamp: new Date().toLocaleTimeString('en-US', { 
                hour: 'numeric', 
                minute: '2-digit' 
            })
        });
        renderMessages();
        showNotification('Error: ' + error.message, 'error');
    } finally {
        isProcessing = false;
        updateUIState(false);
    }
}

sendBtn.addEventListener('click', sendMessage);
messageInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
        sendMessage();
    }
});

// Theme Toggle
function toggleTheme() {
    isDarkTheme = !isDarkTheme;
    
    if (isDarkTheme) {
        body.classList.remove('light-theme');
        body.classList.add('dark-theme');
        themeToggle.classList.add('active');
        themeStatus.textContent = 'Enabled - Easy on the eyes';
        
        // Update icons
        themeIcon.setAttribute('data-lucide', 'moon');
        themeToggleIcon.setAttribute('data-lucide', 'moon');
    } else {
        body.classList.remove('dark-theme');
        body.classList.add('light-theme');
        themeToggle.classList.remove('active');
        themeStatus.textContent = 'Disabled - Switch to dark mode';
        
        // Update icons
        themeIcon.setAttribute('data-lucide', 'sun');
        themeToggleIcon.setAttribute('data-lucide', 'sun');
    }
    
    // Reinitialize Lucide icons
    lucide.createIcons();
}

themeToggle.addEventListener('click', toggleTheme);

// Subjects
function renderSubjects() {
    if (subjects.length === 0) {
        subjectsList.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">
                    <i data-lucide="book-open"></i>
                </div>
                <h3 class="empty-title">No subjects yet</h3>
                <p class="empty-text">Create your first subject to organize your conversations</p>
            </div>
        `;
    } else {
        subjectsList.innerHTML = subjects.map(subject => `
            <div class="subject-card">
                <h3>${subject.name}</h3>
            </div>
        `).join('');
    }
    
    lucide.createIcons();
}

addSubjectBtn.addEventListener('click', () => {
    const subjectName = prompt('Enter subject name:');
    if (subjectName && subjectName.trim()) {
        subjects.push({
            id: subjects.length + 1,
            name: subjectName.trim()
        });
        renderSubjects();
    }
});

// Settings
systemPrompt.addEventListener('input', (e) => {
    const length = e.target.value.length;
    charCount.textContent = length;
});

// Load configuration from server
async function loadConfig() {
    try {
        const response = await fetch('http://localhost:5000/api/config');
        config = await response.json();
        updateSettingsForm();
    } catch (error) {
        console.error('Error loading config:', error);
    }
}

// Update settings form with current configuration
function updateSettingsForm() {
    document.getElementById('bot-name').value = config.bot.name;
    document.getElementById('bot-personality').value = config.bot.personality;
    document.getElementById('bot-greeting').value = config.bot.greeting;
    document.getElementById('bot-temperature').value = config.bot.temperature;
    document.getElementById('bot-context').value = config.bot.context;
    document.getElementById('bot-tone').value = config.bot.response_style.tone;
    document.getElementById('safety').value = 'default';
}

// Save configuration to server
async function saveConfig() {
    const newConfig = {
        ...config,
        bot: {
            ...config.bot,
            name: document.getElementById('bot-name').value,
            personality: document.getElementById('bot-personality').value,
            greeting: document.getElementById('bot-greeting').value,
            temperature: parseFloat(document.getElementById('bot-temperature').value),
            context: document.getElementById('bot-context').value,
            response_style: {
                ...config.bot.response_style,
                tone: document.getElementById('bot-tone').value
            }
        }
    };

    try {
        const response = await fetch('http://localhost:5000/api/config', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(newConfig)
        });

        const data = await response.json();
        if (data.message) {
            config = newConfig;
            alert('Settings saved successfully!');
        }
    } catch (error) {
        console.error('Error saving config:', error);
        alert('Error saving settings');
    }
}

resetBtn.addEventListener('click', () => {
    document.getElementById('api-key').value = '';
    document.getElementById('safety').value = 'default';
    document.getElementById('bot-name').value = 'AI Assistant';
    document.getElementById('bot-personality').value = 'friendly and helpful';
    document.getElementById('bot-greeting').value = 'Hello! 👋 How can I help you today?';
    document.getElementById('bot-temperature').value = '0.7';
    document.getElementById('bot-context').value = 'You are a helpful AI assistant that provides clear and concise answers.';
    document.getElementById('bot-tone').value = 'professional';
    localStorage.removeItem('google_api_key');
});

saveBtn.addEventListener('click', async () => {
    const apiKey = document.getElementById('api-key').value;
    if (apiKey) {
        localStorage.setItem('google_api_key', apiKey);
    }
    await saveConfig();
});

// UI State Management
function updateUIState(isLoading) {
    const sendButton = document.getElementById('send-btn');
    const input = document.getElementById('message-input');
    
    if (isLoading) {
        sendButton.disabled = true;
        input.disabled = true;
        sendButton.innerHTML = '<i data-lucide="loader" class="animate-spin"></i>';
    } else {
        sendButton.disabled = false;
        input.disabled = false;
        sendButton.innerHTML = '<i data-lucide="send"></i>';
    }
    
    lucide.createIcons();
}

// Notifications
function showNotification(message, type = 'info') {
    const notification = document.createElement('div');
    notification.className = `notification ${type}`;
    notification.textContent = message;
    
    document.body.appendChild(notification);
    
    setTimeout(() => {
        notification.classList.add('show');
    }, 100);
    
    setTimeout(() => {
        notification.classList.remove('show');
        setTimeout(() => notification.remove(), 300);
    }, 5000);
}

// Chat History Management
async function loadChatHistory() {
    try {
        const response = await fetch('http://localhost:5000/api/chat/history');
        const data = await response.json();
        
        if (data.conversations && data.conversations.length > 0) {
            const lastConversation = data.conversations[data.conversations.length - 1];
            currentConversationId = lastConversation.id;
            messages = lastConversation.messages.map((msg, index) => {
                const formattedMessage = {
                    id: index + 1,
                    text: msg.text,
                    sender: msg.sender,
                    timestamp: new Date(msg.timestamp).toLocaleTimeString('en-US', {
                        hour: 'numeric',
                        minute: '2-digit'
                    })
                };

                // Preserve any attachments from the original message
                if (msg.attachment) {
                    formattedMessage.attachment = msg.attachment;
                }

                return formattedMessage;
            });
        }
    } catch (error) {
        console.error('Error loading chat history:', error);
        showNotification('Failed to load chat history', 'error');
    }
}

async function clearChatHistory() {
    try {
        await fetch('http://localhost:5000/api/chat/clear', { method: 'POST' });
        messages = [];
        currentConversationId = null;
        renderMessages();
        showNotification('Chat history cleared successfully', 'success');
    } catch (error) {
        console.error('Error clearing chat history:', error);
        showNotification('Failed to clear chat history', 'error');
    }
}

// Initialize
async function initialize() {
    // Set theme
    document.body.classList.add(isDarkTheme ? 'dark-theme' : 'light-theme');
    themeToggle.classList.toggle('active', isDarkTheme);
    
    try {
        await loadConfig();
        await loadChatHistory();
        
        if (messages.length === 0 && config && config.bot.greeting) {
            messages.push({
                id: 1,
                text: config.bot.greeting,
                sender: 'bot',
                timestamp: new Date().toLocaleTimeString('en-US', { 
                    hour: 'numeric', 
                    minute: '2-digit' 
                })
            });
        }
        
        renderMessages();
        renderSubjects();
    } catch (error) {
        console.error('Initialization error:', error);
        showNotification('Failed to initialize the chat. Please refresh the page.', 'error');
    }
}

// Add clear history button event listener
document.querySelector('.trash-2').closest('button').addEventListener('click', clearChatHistory);

// Initialize the application
// Media Handling
async function startVoiceRecording() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaRecorder = new MediaRecorder(stream);
        isRecording = true;
        recordedChunks = [];
        recordingStartTime = Date.now();

        mediaRecorder.ondataavailable = (e) => {
            if (e.data.size > 0) {
                recordedChunks.push(e.data);
            }
        };

        mediaRecorder.onstop = async () => {
            const audioBlob = new Blob(recordedChunks, { type: 'audio/webm' });
            const audioUrl = URL.createObjectURL(audioBlob);
            showAudioPreview(audioUrl);
            stream.getTracks().forEach(track => track.stop());
            
            // Send audio for analysis
            try {
                const formData = new FormData();
                formData.append('audio', audioBlob, 'recording.webm');
                
                const response = await fetch('http://localhost:5000/api/analyze-voice', {
                    method: 'POST',
                    body: formData
                });
                
                const data = await response.json();
                
                if (!response.ok) {
                    if (data.error === 'Could not understand audio') {
                        showNotification('Could not understand the audio. Please speak clearly and try again.', 'warning');
                    } else {
                        throw new Error(data.error || 'Failed to analyze voice');
                    }
                    return;
                }
                
                if (data.text) {
                    messageInput.value = data.text;
                    showNotification('Voice transcribed successfully!', 'success');
                }
            } catch (error) {
                console.error('Error analyzing voice:', error);
                showNotification('Failed to analyze voice recording. Make sure ffmpeg is installed.', 'error');
            }
        };

        mediaRecorder.start();
        voiceBtn.classList.add('recording');
        voiceIndicator.style.display = 'flex';
        
        // Update recording time
        recordingTimer = setInterval(updateRecordingTime, 1000);
        
    } catch (error) {
        console.error('Error starting recording:', error);
        showNotification('Could not access microphone', 'error');
    }
}

function stopVoiceRecording() {
    if (mediaRecorder && isRecording) {
        mediaRecorder.stop();
        isRecording = false;
        voiceBtn.classList.remove('recording');
        voiceIndicator.style.display = 'none';
        clearInterval(recordingTimer);
    }
}

function updateRecordingTime() {
    if (recordingStartTime) {
        const duration = Math.floor((Date.now() - recordingStartTime) / 1000);
        const minutes = Math.floor(duration / 60);
        const seconds = duration % 60;
        voiceTime.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
    }
}

function showAudioPreview(audioUrl) {
    previewArea.innerHTML = `
        <div class="preview-content">
            <audio src="${audioUrl}" controls></audio>
            <button class="remove-preview" onclick="clearPreview()">
                <i data-lucide="x"></i>
            </button>
        </div>
    `;
    previewArea.style.display = 'block';
    lucide.createIcons();
}

async function handleImageUpload(event) {
    event.preventDefault(); // Prevent default file input behavior
    
    try {
        const response = await fetch('http://localhost:5000/api/select-image', {
            method: 'POST'
        });
        
        const data = await response.json();
        
        if (response.status === 400) {
            if (data.message === 'No file selected') {
                return; // User cancelled selection
            }
            showNotification(data.error || 'Invalid file selected', 'error');
            return;
        }
        
        if (!response.ok) {
            throw new Error(data.error || 'Error selecting image');
        }
        
        showImagePreview(data.imageData);
    } catch (error) {
        console.error('Error selecting image:', error);
        showNotification('Error selecting image', 'error');
    }
}

function showImagePreview(imageUrl) {
    previewArea.innerHTML = `
        <div class="preview-content">
            <img src="${imageUrl}" alt="Preview" class="image-preview">
            <button class="remove-preview" onclick="clearPreview()">
                <i data-lucide="x"></i>
            </button>
        </div>
    `;
    previewArea.style.display = 'block';
    lucide.createIcons();
}

function clearPreview() {
    previewArea.innerHTML = '';
    previewArea.style.display = 'none';
}

// Voice button event listeners
voiceBtn.addEventListener('mousedown', startVoiceRecording);
voiceBtn.addEventListener('mouseup', stopVoiceRecording);
voiceBtn.addEventListener('mouseleave', stopVoiceRecording);

// Image button event listener
imageBtn.addEventListener('click', handleImageUpload);

initialize();