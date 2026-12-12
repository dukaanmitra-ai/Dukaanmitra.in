import axios from "axios";
import { SttProvider } from "../agents/voice.agent";
import { OcrProvider } from "../agents/ocr.agent";

export interface HttpSttConfig {
  apiUrl: string;
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
}

export interface HttpOcrConfig {
  apiUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

export class HttpSttProvider implements SttProvider {
  private readonly apiUrl: string;
  private readonly apiKey?: string;
  private readonly model?: string;
  private readonly timeoutMs: number;

  constructor(config: HttpSttConfig) {
    this.apiUrl = config.apiUrl;
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  async transcribe(
    audioUrl: string,
    languageHint: string = "hi"
  ): Promise<{
    transcript: string;
    language: string;
    confidence: number;
  }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const response = await axios.post(
      this.apiUrl,
      {
        audio_url: audioUrl,
        media_url: audioUrl,
        language: languageHint,
        ...(this.model ? { model: this.model } : {}),
      },
      {
        headers,
        timeout: this.timeoutMs,
      }
    );

    const data = response.data ?? {};
    const transcript = String(data.transcript ?? data.text ?? "").trim();
    const language = String(data.language ?? languageHint);
    const confidence = typeof data.confidence === "number" ? data.confidence : 0.85;

    return { transcript, language, confidence };
  }
}

export class HttpOcrProvider implements OcrProvider {
  private readonly apiUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(config: HttpOcrConfig) {
    this.apiUrl = config.apiUrl;
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  async recognize(imageUrl: string): Promise<{ text: string; confidence: number }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const response = await axios.post(
      this.apiUrl,
      {
        image_url: imageUrl,
        url: imageUrl,
      },
      {
        headers,
        timeout: this.timeoutMs,
      }
    );

    const data = response.data ?? {};
    const text = String(data.text ?? data.ocrText ?? "").trim();
    const confidence = typeof data.confidence === "number" ? data.confidence : 0.85;

    return { text, confidence };
  }
}

export function createSttProvider(env: NodeJS.ProcessEnv = process.env): SttProvider | null {
  const apiUrl = env.STT_API_URL?.trim();
  if (!apiUrl) {
    return null;
  }
  return new HttpSttProvider({
    apiUrl,
    apiKey: env.STT_API_KEY?.trim() || undefined,
    model: env.STT_MODEL?.trim() || undefined,
  });
}

export function createOcrProvider(env: NodeJS.ProcessEnv = process.env): OcrProvider | null {
  const apiUrl = env.OCR_API_URL?.trim();
  if (!apiUrl) {
    return null;
  }
  return new HttpOcrProvider({
    apiUrl,
    apiKey: env.OCR_API_KEY?.trim() || undefined,
  });
}

export function createMediaProviders(env: NodeJS.ProcessEnv = process.env): {
  sttProvider: SttProvider | null;
  ocrProvider: OcrProvider | null;
} {
  return {
    sttProvider: createSttProvider(env),
    ocrProvider: createOcrProvider(env),
  };
}
