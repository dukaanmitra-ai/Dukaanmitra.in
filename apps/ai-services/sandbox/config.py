"""
DukaanMitra AI Engineering Sandbox - Configuration Module
"""

import os

class SandboxConfig:
    EXECUTION_MODE = os.getenv("EXECUTION_MODE", "sandbox")
    MODEL_PROVIDER = os.getenv("MODEL_PROVIDER", "mock").lower()  # mock | ollama | vertex | groq
    MODEL_NAME = os.getenv("MODEL_NAME", "llama-3.3-70b-versatile")

    # Local open-source AI (Ollama)
    OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5:7b")

    # Groq Cloud Inference (Llama 3.3 70B; supports deterministic offline fixture replay for PRs)
    GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
    GROQ_BASE_URL = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
    GROQ_MODEL = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    GROQ_REPLAY_MODE = os.getenv("GROQ_REPLAY_MODE", "fixture").lower()  # fixture | live

    # Google Cloud Vertex AI
    GOOGLE_CLOUD_PROJECT = os.getenv("GOOGLE_CLOUD_PROJECT", "")
    GOOGLE_CLOUD_LOCATION = os.getenv("GOOGLE_CLOUD_LOCATION", "global")
    GOOGLE_GENAI_USE_ENTERPRISE = os.getenv("GOOGLE_GENAI_USE_ENTERPRISE", "True").lower() == "true"

    # Core-Engine & n8n Automation Webhook Emitter / Event Bridge
    CORE_ENGINE_URL = os.getenv("CORE_ENGINE_URL", "http://localhost:3000")
    N8N_WEBHOOK_URL = os.getenv("N8N_WEBHOOK_URL", "")
    N8N_WEBHOOK_SECRET = os.getenv("N8N_WEBHOOK_SECRET", "")
    N8N_WEBHOOK_TIMEOUT_SECONDS = float(os.getenv("N8N_WEBHOOK_TIMEOUT_SECONDS", "10"))
    MAX_RECURSION_DEPTH = int(os.getenv("N8N_MAX_RECURSION_DEPTH", "3"))

    # Database
    DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://dukaanmitra:sandbox_pass@localhost:5432/dukaanmitra_sandbox")

    # Security Guardrails
    DENY_BY_DEFAULT = True
    MAX_UNAPPROVED_SPENDING = 0  # Zero financial transaction without explicit human approval
    AUDIT_RETENTION_DAYS = 365

    @classmethod
    def get_model_provider(cls) -> str:
        return os.getenv("MODEL_PROVIDER", cls.MODEL_PROVIDER).lower()

    @classmethod
    def get_groq_api_key(cls) -> str:
        return os.getenv("GROQ_API_KEY", cls.GROQ_API_KEY)

    @classmethod
    def get_groq_model(cls) -> str:
        return os.getenv("GROQ_MODEL", cls.GROQ_MODEL)

    @classmethod
    def get_n8n_webhook_secret(cls) -> str:
        return os.getenv("N8N_WEBHOOK_SECRET", cls.N8N_WEBHOOK_SECRET)

    @classmethod
    def get_core_engine_url(cls) -> str:
        return os.getenv("CORE_ENGINE_URL", cls.CORE_ENGINE_URL).rstrip("/")

config = SandboxConfig()
