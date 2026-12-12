"""
DukaanMitra AI Engineering Sandbox - Groq Llama-3.3-70b Model Provider
Implements BaseAIModel for unified server-side inference through Groq's
OpenAI-compatible Chat Completions API (and optional injected SDK client)
with tenant- and role-isolated feedback injection.
"""

import json
import os
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

from .base import BaseAIModel
from ..config import config


class GroqModel(BaseAIModel):
    """Groq LLM provider targeting llama-3.3-70b-versatile."""

    DEFAULT_MODEL = "llama-3.3-70b-versatile"

    def __init__(
        self,
        api_key: Optional[str] = None,
        model_name: Optional[str] = None,
        base_url: Optional[str] = None,
        client: Any = None,
        timeout: int = 30,
    ):
        self.api_key = (
            api_key
            if api_key is not None
            else os.getenv("GROQ_API_KEY", config.get_groq_api_key())
        )
        self.model_name = (
            model_name
            or os.getenv("GROQ_MODEL", config.get_groq_model())
            or self.DEFAULT_MODEL
        )
        self.base_url = (
            base_url or os.getenv("GROQ_BASE_URL", config.GROQ_BASE_URL)
        ).rstrip("/")
        self._client = client
        self.timeout = timeout

    def _call_http_api(self, messages: List[Dict[str, str]], temperature: float = 0.2) -> str:
        url = f"{self.base_url}/chat/completions"
        payload = {
            "model": self.model_name,
            "messages": messages,
            "temperature": temperature,
        }
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as response:
                raw_body = response.read().decode("utf-8")
                result = json.loads(raw_body)
                choices = result.get("choices") or []
                if choices and isinstance(choices[0], dict):
                    message = choices[0].get("message") or {}
                    if isinstance(message, dict) and isinstance(message.get("content"), str):
                        return message["content"]
                return ""
        except Exception as exc:
            return f"[GROQ_FALLBACK] Error contacting Groq ({self.model_name}): {str(exc)}"

    def generate(self, prompt: str, system_instruction: str = "") -> str:
        messages: List[Dict[str, str]] = []
        if system_instruction:
            messages.append({"role": "system", "content": system_instruction})
        messages.append({"role": "user", "content": prompt})

        if self._client is not None:
            completion = self._client.chat.completions.create(
                model=self.model_name,
                messages=messages,
                temperature=0.2,
            )
            if completion and getattr(completion, "choices", None):
                return (completion.choices[0].message.content or "").strip()
            return ""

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
        feedback_block = self._format_feedback_block(context or {})
        sys_prompt = (
            f"You are the DukaanMitra '{agent}' copilot powered by Groq ({self.model_name}). "
            "Respond with a JSON object containing keys: summary, recommendation, action_type, "
            "structured_payload, confidence_score. Never execute financial ledger mutations directly "
            "or exceed MAX_UNAPPROVED_SPENDING=0; always propose actions for human approval. "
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
        raw_text = self.generate(user_prompt, sys_prompt).strip()

        feedback_examples = (context or {}).get("feedback_examples") or []
        structured_payload: Dict[str, Any] = {
            "provider": "groq",
            "model": self.model_name,
            "feedback_count": len(feedback_examples),
            "prompt_included_feedback": bool(feedback_block),
        }

        parsed = self._try_extract_json(raw_text)
        if isinstance(parsed, dict):
            if "structured_payload" in parsed:
                nested = parsed.get("structured_payload")
                if isinstance(nested, dict):
                    structured_payload.update(nested)
                else:
                    structured_payload["value"] = nested
            else:
                structured_payload.update(parsed)

            summary = str(
                parsed.get("summary")
                or f"Groq ({self.model_name}) analysis completed for {agent}."
            )
            recommendation_text = str(parsed.get("recommendation") or raw_text)
            action_type = str(parsed.get("action_type") or "RECOMMENDATION_ONLY")
            confidence = parsed.get("confidence_score", 0.92)
            try:
                confidence_val = float(confidence)
            except (TypeError, ValueError):
                confidence_val = 0.92

            return {
                "agent": agent,
                "summary": summary,
                "recommendation": recommendation_text,
                "action_type": action_type,
                "structured_payload": structured_payload,
                "evidence": evidence,
                "confidence_score": max(0.0, min(1.0, confidence_val)),
            }

        return {
            "agent": agent,
            "summary": f"Groq ({self.model_name}) analysis completed for {agent}.",
            "recommendation": raw_text,
            "action_type": "RECOMMENDATION_ONLY",
            "structured_payload": structured_payload,
            "evidence": evidence,
            "confidence_score": 0.92,
        }

    @staticmethod
    def _try_extract_json(text: str) -> Optional[Dict[str, Any]]:
        if not text:
            return None
        stripped = text.strip()
        if stripped.startswith("{") and stripped.endswith("}"):
            try:
                candidate = json.loads(stripped)
                if isinstance(candidate, dict):
                    return candidate
            except Exception:
                pass
        start = stripped.find("{")
        end = stripped.rfind("}")
        if start != -1 and end > start:
            try:
                candidate = json.loads(stripped[start : end + 1])
                if isinstance(candidate, dict):
                    return candidate
            except Exception:
                return None
        return None
