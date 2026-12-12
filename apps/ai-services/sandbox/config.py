"""
DukaanMitra AI Engineering Sandbox - Configuration Module
"""

import os

class SandboxConfig:
    EXECUTION_MODE = os.getenv("EXECUTION_MODE", "sandbox")
    MODEL_PROVIDER = os.getenv("MODEL_PROVIDER", "mock").lower()  # mock | ollama | vertex | groq
    MODEL_NAME = os.getenv("MODEL_NAME", "gemini-3.8-flash")
    
    # Groq Llama-3.3-70b (supports deterministic offline fixture replay for PRs)
    GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
    GROQ_BASE_URL = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
    GROQ_MODEL = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    GROQ_REPLAY_MODE = os.getenv("GROQ_REPLAY_MODE", "fixture").lower()  # fixture | live
    
    # Local open-source AI (Ollama)
    OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5:7b")

    # n8n Automation Webhook Emitter
    N8N_WEBHOOK_URL = os.getenv("N8N_WEBHOOK_URL", "")
    N8N_WEBHOOK_SECRET = os.getenv("N8N_WEBHOOK_SECRET", "")
    N8N_WEBHOOK_TIMEOUT_SECONDS = float(os.getenv("N8N_WEBHOOK_TIMEOUT_SECONDS", "10"))
    
    # Google Cloud Vertex AI
    GOOGLE_CLOUD_PROJECT = os.getenv("GOOGLE_CLOUD_PROJECT", "")
    GOOGLE_CLOUD_LOCATION = os.getenv("GOOGLE_CLOUD_LOCATION", "global")
    GOOGLE_GENAI_USE_ENTERPRISE = os.getenv("GOOGLE_GENAI_USE_ENTERPRISE", "True").lower() == "true"
    
    # Database
    DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://dukaanmitra:sandbox_pass@localhost:5432/dukaanmitra_sandbox")
    
    # Security Guardrails
    DENY_BY_DEFAULT = True
    MAX_UNAPPROVED_SPENDING = 0  # Zero financial transaction without explicit human approval
    AUDIT_RETENTION_DAYS = 365

config = SandboxConfig()
