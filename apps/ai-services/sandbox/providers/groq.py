"""
DukaanMitra AI Engineering Sandbox - Groq Llama-3.3-70b Model Provider
Implements BaseAIModel for unified server-side inference through Groq.
"""

import json
import urllib.request
import urllib.error
from typing import Dict, Any, List, Optional
from .base import BaseAIModel
from ..config import config

try:
    from groq import Groq  # type: ignore
except ImportError:
    Groq = None  # type: ignore


class GroqModel(BaseAIModel):
    """Groq LLM provider targeting llama-3.3-70b-versatile."""

    DEFAULT_MODEL = "llama-3.3-70b-versatile"

    def __init__(
        self,
        api_key: Optional[str] = None,
        model_name: Optional[str] = None,
        base_url: Optional[str] = None,
        client: Any = None,
    ):
        self.api_key = api_key if api_key is not None else config.get_groq_api_key()
        self.model_name = model_name or config.get_groq_model() or self.DEFAULT_MODEL
        self.base_url = (base_url or config.GROQ_BASE_URL).rstrip("/")
        self._client = client

    def _get_sdk_client(self):
        if self._client is not None:
            return self._client
        if Groq is not None and self.api_key:
            self._client = Groq(api_key=self.api_key)
            return self._client
        return None

    def _call_http_api(self, messages: List[Dict[str, str]], temperature: float = 0.2) -> str:
        url = f"{self.base_url}/chat/completions"
        payload = {
            "model": self.model_name,
            "messages": messages,
            "temperature": temperature,
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.api_key}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as response:
            result = json.loads(response.read().decode("utf-8"))
            choices = result.get("choices") or []
            if choices:
                return (choices[0].get("message") or {}).get("content", "")
            return ""

    def generate(self, prompt: str, system_instruction: str = "") -> str:
        messages: List[Dict[str, str]] = []
        if system_instruction:
            messages.append({"role": "system", "content": system_instruction})
        messages.append({"role": "user", "content": prompt})

        sdk_client = self._get_sdk_client()
        if sdk_client is not None:
            completion = sdk_client.chat.completions.create(
                model=self.model_name,
                messages=messages,
                temperature=0.2,
            )
            if completion and getattr(completion, "choices", None):
                return (completion.choices[0].message.content or "").strip()
            return ""

        if not self.api_key:
            raise RuntimeError("GROQ_API_KEY is not configured for GroqModel")

        return self._call_http_api(messages).strip()

    @staticmethod
    def _format_feedback_block(context: Dict[str, Any]) -> str:
        examples = context.get("feedback_examples") or []
        if not examples:
            return ""
        lines = ["Verified Tenant Feedback & Historical Corrections (strictly scoped to this tenant/role):"]
        for idx, item in enumerate(examples, 1):
            cat = item.get("category", "general")
            inp = item.get("input_text", "")
            corr = item.get("correction_text", "")
            meta = item.get("metadata") or {}
            line = f"{idx}. [{cat}] Input: {inp} -> Verified: {corr}"
            if meta:
                line += f" | Details: {json.dumps(meta, ensure_ascii=False)}"
            lines.append(line)
        return "\n".join(lines)

    def generate_recommendation(
        self,
        agent: str,
        question: str,
        evidence: List[Dict[str, Any]],
        context: Dict[str, Any],
    ) -> Dict[str, Any]:
        feedback_block = self._format_feedback_block(context)
        sys_prompt = (
            f"You are the DukaanMitra '{agent}' copilot powered by Groq ({self.model_name}). "
            "Provide concise, accurate retail and financial recommendations. "
            "Never execute financial ledger mutations directly; always propose actions for human approval. "
            "If asked to parse a Hinglish khata/ledger command, include a JSON object with keys "
            "'action', 'customer_name', 'amount', 'entry_type' ('debit' or 'credit'), and 'summary'."
        )
        prompt_parts = [
            f"Agent: {agent}",
            f"Question: {question}",
            f"Evidence: {json.dumps(evidence, ensure_ascii=False)}",
        ]
        if feedback_block:
            prompt_parts.append(feedback_block)
        safe_context = {k: v for k, v in (context or {}).items() if k != "feedback_examples"}
        if safe_context:
            prompt_parts.append(f"Context: {json.dumps(safe_context, ensure_ascii=False)}")

        user_prompt = "\n".join(prompt_parts)
        raw_text = self.generate(user_prompt, sys_prompt)

        structured_payload: Dict[str, Any] = {
            "provider": "groq",
            "model": self.model_name,
            "feedback_count": len(context.get("feedback_examples") or []),
            "prompt_included_feedback": bool(feedback_block),
        }

        # Extract JSON block if the model returned structured JSON
        parsed_json = self._try_extract_json(raw_text)
        if isinstance(parsed_json, dict):
            structured_payload.update(parsed_json)

        summary = (
            structured_payload.get("summary")
            if isinstance(structured_payload.get("summary"), str)
            else f"Groq ({self.model_name}) analysis completed for {agent}."
        )
        action_type = (
            structured_payload.get("action_type")
            if isinstance(structured_payload.get("action_type"), str)
            else "RECOMMENDATION_ONLY"
        )

        return {
            "agent": agent,
            "summary": summary,
            "recommendation": raw_text.strip(),
            "action_type": action_type,
            "structured_payload": structured_payload,
            "evidence": evidence,
            "confidence_score": float(structured_payload.get("confidence_score", 0.92)),
        }

    @staticmethod
    def _try_extract_json(text: str) -> Optional[Dict[str, Any]]:
        if not text:
            return None
        stripped = text.strip()
        if stripped.startswith("{") and stripped.endswith("}"):
            try:
                return json.loads(stripped)
            except Exception:
                pass
        start = stripped.find("{")
        end = stripped.rfind("}")
        if start != -1 and end > start:
            try:
                return json.loads(stripped[start : end + 1])
            except Exception:
                return None
        return None
