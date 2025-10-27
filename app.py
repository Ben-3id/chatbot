from flask import Flask, request, jsonify, send_file
from flask_cors import CORS
import google.generativeai as genai
import json
import os
import logging
from datetime import datetime
from functools import wraps
import threading
import time
import tkinter as tk
from tkinter import filedialog
import base64
from pathlib import Path
import speech_recognition as sr
from pydub import AudioSegment
import tempfile

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
    handlers=[
        logging.FileHandler('chatbot.log'),
        logging.StreamHandler()
    ]
)
logger = logging.getLogger(__name__)


# Global variables declaration
config = None
model = None
MODEL_NAME = 'gemini-2.5-flash'  # Updated model name
GOOGLE_API_KEY = os.getenv('GOOGLE_API_KEY', None)  # Remove hardcoded API key

app = Flask(__name__)
CORS(app)  # Enable CORS for all routes

# Rate limiting
class RateLimiter:
    def __init__(self, max_requests=60, time_window=60):
        self.max_requests = max_requests
        self.time_window = time_window
        self.requests = {}
        
        # Start cleanup thread
        cleanup_thread = threading.Thread(target=self._cleanup_old_requests, daemon=True)
        cleanup_thread.start()
    
    def is_allowed(self, key):
        now = time.time()
        if key not in self.requests:
            self.requests[key] = []
        
        # Remove old requests
        self.requests[key] = [req_time for req_time in self.requests[key]
                            if now - req_time < self.time_window]
        
        # Check if under limit
        if len(self.requests[key]) < self.max_requests:
            self.requests[key].append(now)
            return True
        return False
    
    def _cleanup_old_requests(self):
        while True:
            time.sleep(60)  # Cleanup every minute
            now = time.time()
            for key in list(self.requests.keys()):
                self.requests[key] = [req_time for req_time in self.requests[key]
                                    if now - req_time < self.time_window]
                if not self.requests[key]:
                    del self.requests[key]

rate_limiter = RateLimiter()

# Decorator for rate limiting
def rate_limit(f):
    @wraps(f)
    def decorated_function(*args, **kwargs):
        key = request.remote_addr
        if not rate_limiter.is_allowed(key):
            return jsonify({'error': 'Rate limit exceeded. Please try again later.'}), 429
        return f(*args, **kwargs)
    return decorated_function

# Load configuration
def load_config():
    try:
        with open('config.json', 'r') as f:
            return json.load(f)
    except Exception as e:
        logger.error(f"Error loading config: {str(e)}")
        return get_default_config()

def get_default_config():
    return {
        "bot": {
            "name": "AI Assistant",
            "personality": "friendly and helpful",
            "greeting": "Hello! 👋 How can I help you today?",
            "context": "You are a helpful AI assistant that provides clear and concise answers.",
            "temperature": 0.7,
            "response_style": {
                "tone": "professional",
                "format": "markdown",
                "max_length": 2000
            },
            "safety_settings": {
                "default": {
                    "harassment": "block",
                    "hate_speech": "block",
                    "sexually_explicit": "block",
                    "dangerous_content": "block"
                },
                "low": {
                    "harassment": "warn",
                    "hate_speech": "warn",
                    "sexually_explicit": "block",
                    "dangerous_content": "warn"
                },
                "high": {
                    "harassment": "block",
                    "hate_speech": "block",
                    "sexually_explicit": "block",
                    "dangerous_content": "block"
                }
            }
        }
    }

# Chat history management
def load_chat_history():
    try:
        with open('chat_history.json', 'r') as f:
            return json.load(f)
    except:
        return {"conversations": []}

def initialize_model(api_key=None):
    global model, GOOGLE_API_KEY
    # Use provided API key or environment variable
    active_key = api_key or GOOGLE_API_KEY
    if active_key:
        try:
            genai.configure(api_key=active_key)
            model = genai.GenerativeModel(MODEL_NAME)
            # Test the model with a simple prompt
            test_response = model.generate_content("Hello")
            if test_response:
                return True
        except Exception as e:
            logger.error(f"Error initializing model: {str(e)}")
            return False
    return False

def initialize_app():
    global config, GOOGLE_API_KEY
    # Load API key from environment
    GOOGLE_API_KEY = os.getenv('GOOGLE_API_KEY', None)
    # Load initial configuration
    config = load_config()

# Initialize the application
initialize_app()

def save_chat_history(history):
    try:
        with open('chat_history.json', 'w') as f:
            json.dump(history, f, indent=4)
    except Exception as e:
        logger.error(f"Error saving chat history: {str(e)}")

def validate_config(config):
    required_fields = [
        'bot.name', 'bot.personality', 'bot.greeting', 'bot.context',
        'bot.temperature', 'bot.response_style.tone', 'bot.safety_settings'
    ]
    
    for field in required_fields:
        parts = field.split('.')
        current = config
        for part in parts:
            if not isinstance(current, dict) or part not in current:
                return False, f"Missing required field: {field}"
            current = current[part]
    
    if not isinstance(config['bot']['temperature'], (int, float)):
        return False, "Temperature must be a number"
    
    return True, None

@app.route('/api/config', methods=['GET'])
@rate_limit
def get_config():
    global config
    if config is None:
        config = load_config()
    return jsonify(config)

@app.route('/api/config', methods=['POST'])
@rate_limit
def update_config():
    try:
        new_config = request.json
        
        # Validate configuration
        is_valid, error = validate_config(new_config)
        if not is_valid:
            return jsonify({'error': error}), 400
        
        # Backup current config
        backup_path = f'config_backup_{datetime.now().strftime("%Y%m%d_%H%M%S")}.json'
        with open(backup_path, 'w') as f:
            json.dump(config, f, indent=4)
        
        # Save new config
        with open('config.json', 'w') as f:
            json.dump(new_config, f, indent=4)
        

        config = new_config
        logger.info("Configuration updated successfully")
        return jsonify({
            'message': 'Configuration updated successfully',
            'backup': backup_path
        })
    except Exception as e:
        logger.error(f"Error updating config: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/api/chat/history', methods=['GET'])
@rate_limit
def get_chat_history():
    try:
        history = load_chat_history()
        return jsonify(history)
    except Exception as e:
        logger.error(f"Error loading chat history: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/api/chat/clear', methods=['POST'])
@rate_limit
def clear_chat_history():
    try:
        save_chat_history({"conversations": []})
        return jsonify({'message': 'Chat history cleared successfully'})
    except Exception as e:
        logger.error(f"Error clearing chat history: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/api/text-to-text', methods=['POST'])
@rate_limit
def text_to_text():
    global config
    try:
        data = request.json
        user_input = data.get('text', '')
        conversation_id = data.get('conversation_id')
        safety_level = data.get('safety', 'default')
        
        if not user_input:
            return jsonify({'error': 'No input text provided'}), 400

        # Get API key from Authorization header
        auth_header = request.headers.get('Authorization')
        if auth_header and auth_header.startswith('Bearer '):
            api_key = auth_header.split(' ')[1]
            if not initialize_model(api_key):
                logger.error("Failed to initialize model with provided API key")
                return jsonify({'error': 'Invalid API key'}), 401
        elif not initialize_model():
            logger.error("No API key provided")
            return jsonify({'error': 'No API key provided'}), 401

        # Load chat history
        history = load_chat_history()
        current_conversation = None
        
        if conversation_id:
            # Find existing conversation
            for conv in history['conversations']:
                if conv['id'] == conversation_id:
                    current_conversation = conv
                    break
        
        if not current_conversation:
            # Create new conversation
            conversation_id = str(int(time.time()))
            current_conversation = {
                'id': conversation_id,
                'messages': [],
                'created_at': datetime.now().isoformat(),
                'updated_at': datetime.now().isoformat()
            }
            history['conversations'].append(current_conversation)

        # Get the bot's personality context
        bot_context = config['bot']['context']
        
        # Build conversation history for context
        conversation_context = []
        for msg in current_conversation['messages'][-5:]:  # Last 5 messages for context
            conversation_context.append(f"{'User' if msg['sender'] == 'user' else 'Assistant'}: {msg['text']}")
        
        # Combine the context with the conversation history and user input
        prompt = f"{bot_context}\n\n"
        if conversation_context:
            prompt += "Previous conversation:\n" + "\n".join(conversation_context) + "\n\n"
        prompt += f"User: {user_input}\nAssistant:"

        # Set safety settings based on configuration
        safety_config = config['bot']['safety_settings'][safety_level]
        
        try:
            # Generate response using Gemini with configured settings
            response = model.generate_content(
                prompt,
                generation_config=genai.types.GenerationConfig(
                    temperature=config['bot']['temperature']
                )
            )
            
            # Save messages to history
            timestamp = datetime.now().isoformat()
            current_conversation['messages'].extend([
                {
                    'text': user_input,
                    'sender': 'user',
                    'timestamp': timestamp
                },
                {
                    'text': response.text,
                    'sender': 'bot',
                    'timestamp': timestamp
                }
            ])
            current_conversation['updated_at'] = timestamp
            
            # Save updated history
            save_chat_history(history)
            
            # Return the response with bot's name and personality
            return jsonify({
                'response': response.text,
                'bot_name': config['bot']['name'],
                'personality': config['bot']['personality'],
                'conversation_id': conversation_id
            })
            
        except Exception as e:
            logger.error(f"Gemini API Error: {str(e)}")
            return jsonify({
                'error': 'Error generating response from Gemini API',
                'details': str(e)
            }), 500

    except Exception as e:
        logger.error(f"Error: {str(e)}")
        return jsonify({'error': 'An error occurred processing your request'}), 500

@app.route('/api/analyze-voice', methods=['POST'])
@rate_limit
def analyze_voice():
    try:
        if 'audio' not in request.files:
            return jsonify({'error': 'No audio file provided'}), 400

        audio_file = request.files['audio']
        
        # Create a temporary directory to store the audio file
        with tempfile.TemporaryDirectory() as temp_dir:
            # Save the uploaded WebM file
            webm_path = os.path.join(temp_dir, 'input.webm')
            audio_file.save(webm_path)
            
            # Convert WebM to WAV using pydub
            wav_path = os.path.join(temp_dir, 'output.wav')
            audio = AudioSegment.from_file(webm_path)
            audio.export(wav_path, format="wav")
            
            # Initialize the recognizer
            recognizer = sr.Recognizer()
            
            # Read the WAV file
            with sr.AudioFile(wav_path) as source:
                # Record the audio from the WAV file
                audio_data = recognizer.record(source)
                
                try:
                    # Perform speech recognition
                    text = recognizer.recognize_google(audio_data)
                    return jsonify({'text': text})
                except sr.UnknownValueError:
                    return jsonify({'error': 'Could not understand audio'}), 400
                except sr.RequestError as e:
                    return jsonify({'error': f'Error with the speech recognition service: {str(e)}'}), 500

    except Exception as e:
        logger.error(f"Error analyzing voice: {str(e)}")
        return jsonify({'error': 'Error processing audio file'}), 500

@app.route('/api/select-image', methods=['POST'])
@rate_limit
def select_image():
    try:
        # Create a hidden root window
        root = tk.Tk()
        root.withdraw()  # Hide the main window
        
        # Open file dialog for image selection
        file_path = filedialog.askopenfilename(
            title="Select Image",
            filetypes=[
                ("Image files", "*.png *.jpg *.jpeg *.gif *.bmp *.webp"),
                ("All files", "*.*")
            ]
        )
        
        if not file_path:
            return jsonify({'message': 'No file selected'}), 400
            
        # Check file size (5MB limit)
        file_size = Path(file_path).stat().st_size
        if file_size > 5 * 1024 * 1024:  # 5MB in bytes
            return jsonify({'error': 'File size exceeds 5MB limit'}), 400
            
        # Read the image file and convert to base64
        with open(file_path, 'rb') as image_file:
            encoded_image = base64.b64encode(image_file.read()).decode('utf-8')
            
        # Get file name and type
        file_name = os.path.basename(file_path)
        file_type = os.path.splitext(file_name)[1].lower()
        
        return jsonify({
            'fileName': file_name,
            'fileType': file_type,
            'fileSize': file_size,
            'imageData': f'data:image/{file_type[1:]};base64,{encoded_image}'
        })
        
    except Exception as e:
        logger.error(f"Error selecting image: {str(e)}")
        return jsonify({'error': 'Error selecting image'}), 500

if __name__ == '__main__':
    app.run(debug=True)