"""
DukaanMitra AI Engineering Sandbox - Configuration Module
"""

import os

class SandboxConfig:
    EXECUTION_MODE = os.getenv("EXECUTION_MODE", "sandbox")
    MODEL_PROVIDER = os.getenv("MODEL_PROVIDER", "mock").lower()  # mock | ollama | vertex | groq
    MODEL_NAME = os.getenv("MODEL_NAME", "llama-3.3-70b-versatile")
    
    # Groq Llama-3.3-70b Copilot Inference
    GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
    GROQ_MODEL = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    GROQ_BASE_URL = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
    GROQ_TIMEOUT_SECONDS = float(os.getenv("GROQ_TIMEOUT_SECONDS", "15"))
    GROQ_MAX_RETRIES = int(os.getenv("GROQ_MAX_RETRIES", "2"))

    # Signed n8n Outbound Webhook Bridge
    N8N_WEBHOOK_URL = os.getenv("N8N_WEBHOOK_URL", "")
    N8N_WEBHOOK_SECRET = os.getenv("N8N_WEBHOOK_SECRET", "")
    N8N_TIMEOUT_SECONDS = float(os.getenv("N8N_TIMEOUT_SECONDS", "15"))
    N8N_MAX_RETRIES = int(os.getenv("N8N_MAX_RETRIES", "2"))

    # Local open-source AI (Ollama)
    OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5:7b")
    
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
