import React, { useState, useRef, useEffect } from "react";
import {
  Send,
  Bot,
  Check,
  CheckCircle2,
  RotateCcw,
  AlertCircle,
  Loader2,
} from "lucide-react";
import {
  sendMunimChat,
  MunimChatError,
  MunimChatErrorKind,
} from "../services/geminiService";
import { logTransaction } from "../services/storeService";
import {
  ParsedTransaction,
  AgentRoutingResponse,
  ChatHistoryMessage,
  TransactionType,
} from "../types";
import { cn } from "../lib/utils";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { Button } from "./ui/Button";

type ConfirmationState = "pending" | "saving" | "confirmed" | "error";

type UserMessage = {
  id: string;
  text: string;
  sender: "user";
  timestamp: Date;
  status: "sent" | "delivered" | "read";
};

type BotMessage = {
  id: string;
  text: string;
  sender: "bot";
  timestamp: Date;
  status?: "read";
  parsed?: ParsedTransaction;
  triage?: AgentRoutingResponse;
  confirmationState?: ConfirmationState;
  confirmationError?: string;
  errorKind?: MunimChatErrorKind;
  failedPrompt?: string;
};

type Message = UserMessage | BotMessage;

interface EditDraft {
  type: TransactionType;
  amount: string;
  customerName: string;
  items: string;
}

function getTransactionTypeBadge(type: TransactionType): {
  label: string;
  className: string;
} {
  if (type === "udhaar") {
    return {
      label: "Udhaar",
      className: "bg-rose-100 text-rose-800",
    };
  }
  if (type === "payment") {
    return {
      label: "Payment",
      className: "bg-blue-100 text-blue-800",
    };
  }
  return {
    label: "Sale",
    className: "bg-emerald-100 text-emerald-800",
  };
}

function getTransactionItemsText(tx: ParsedTransaction): string {
  if ("items" in tx && tx.items?.trim()) return tx.items.trim();
  if (tx.description?.trim()) return tx.description.trim();
  return tx.type === "payment" ? "Udhaar payment" : "General items";
}

function buildHistoryFromMessages(msgs: Message[]): ChatHistoryMessage[] {
  return msgs
    .filter((m) => !(m.sender === "bot" && m.failedPrompt))
    .map((m) => ({
      role: m.sender === "bot" ? ("model" as const) : ("user" as const),
      parts: [{ text: m.text }],
    }));
}

export const WhatsAppSimulation: React.FC<{ storeId?: string }> = ({
  storeId = "demo-mode",
}) => {
  const { trackEvent } = useAnalyticsEvent();
  const [messages, setMessages] = useState<Message[]>([
    {
      id: "welcome-1",
      text: "Namaste! Send me a sale, udhaar, or payment message and I will log it for you.",
      sender: "bot",
      timestamp: new Date(Date.now() - 60_000),
      status: "read",
    },
  ]);
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [editValidationError, setEditValidationError] = useState<string | null>(
    null,
  );

  const isSubmittingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isTyping]);

  const executeChatRequest = async (
    promptText: string,
    historyForRequest: ChatHistoryMessage[],
    replaceErrorMessageId?: string,
  ) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsTyping(true);

    if (replaceErrorMessageId) {
      setMessages((prev) => prev.filter((m) => m.id !== replaceErrorMessageId));
    }

    try {
      const response = await sendMunimChat({
        message: promptText,
        storeId,
        history: historyForRequest,
      });

      const botMessage: BotMessage = {
        id: `bot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text: response.reply,
        sender: "bot",
        timestamp: new Date(),
        status: "read",
        triage: response.triage,
        parsed: response.parsedTransaction,
        confirmationState: response.parsedTransaction ? "pending" : undefined,
      };

      setMessages((prev) =>
        prev
          .map((m) =>
            m.sender === "user" && m.status !== "read"
              ? { ...m, status: "read" as const }
              : m,
          )
          .concat(botMessage),
      );
    } catch (error) {
      console.error("AI processing error:", error);
      const chatError =
        error instanceof MunimChatError
          ? error
          : new MunimChatError(
              "Network error: Could not reach Munim AI. Check your connection and retry.",
              "network",
            );

      const errorMessage: BotMessage = {
        id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text: chatError.message,
        sender: "bot",
        timestamp: new Date(),
        status: "read",
        errorKind: chatError.kind,
        failedPrompt: promptText,
      };

      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      isSubmittingRef.current = false;
      setIsTyping(false);
    }
  };

  const handleSend = async () => {
    const trimmed = input.trim();
    if (!trimmed || isTyping || isSubmittingRef.current) return;

    trackEvent("whatsapp_message_sent", { store_id: storeId });

    const historySnapshot = buildHistoryFromMessages(messages);
    const userMessage: UserMessage = {
      id: `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: trimmed,
      sender: "user",
      timestamp: new Date(),
      status: "sent",
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");

    await executeChatRequest(trimmed, historySnapshot);
  };

  const handleRetry = async (errorMsg: BotMessage) => {
    if (!errorMsg.failedPrompt || isTyping || isSubmittingRef.current) return;

    const idx = messages.findIndex((m) => m.id === errorMsg.id);
    const priorMessages = idx >= 0 ? messages.slice(0, idx) : messages;
    // Exclude the last user bubble (which is the failedPrompt itself) from history
    const historyWithoutLastUser =
      priorMessages.length > 0 &&
      priorMessages[priorMessages.length - 1].sender === "user"
        ? priorMessages.slice(0, -1)
        : priorMessages;

    await executeChatRequest(
      errorMsg.failedPrompt,
      buildHistoryFromMessages(historyWithoutLastUser),
      errorMsg.id,
    );
  };

  const startEditing = (msg: BotMessage) => {
    if (!msg.parsed) return;
    setEditingMessageId(msg.id);
    setEditValidationError(null);
    setEditDraft({
      type: msg.parsed.type,
      amount: String(msg.parsed.amount),
      customerName: msg.parsed.customerName || "",
      items: getTransactionItemsText(msg.parsed),
    });
  };

  const cancelEditing = () => {
    setEditingMessageId(null);
    setEditDraft(null);
    setEditValidationError(null);
  };

  const applyEditAndSaveDraft = (msgId: string): ParsedTransaction | null => {
    if (!editDraft) return null;
    const numericAmount = Number(editDraft.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setEditValidationError("Enter a valid positive amount.");
      return null;
    }

    const customerName = editDraft.customerName.trim();
    if (
      (editDraft.type === "udhaar" || editDraft.type === "payment") &&
      !customerName
    ) {
      setEditValidationError("Customer name is required for udhaar/payment.");
      return null;
    }

    const items = editDraft.items.trim();
    const updated: ParsedTransaction =
      editDraft.type === "sale"
        ? {
            type: "sale",
            amount: Math.round(numericAmount * 100) / 100,
            ...(customerName ? { customerName } : {}),
            ...(items ? { items, description: items } : {}),
          }
        : editDraft.type === "udhaar"
          ? {
              type: "udhaar",
              amount: Math.round(numericAmount * 100) / 100,
              customerName,
              ...(items ? { items, description: items } : {}),
            }
          : {
              type: "payment",
              amount: Math.round(numericAmount * 100) / 100,
              customerName,
              ...(items ? { description: items } : {}),
            };

    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.sender === "bot" ? { ...m, parsed: updated } : m,
      ),
    );
    setEditingMessageId(null);
    setEditDraft(null);
    setEditValidationError(null);
    return updated;
  };

  const handleConfirmTransaction = async (msg: BotMessage) => {
    if (
      !msg.parsed ||
      msg.confirmationState === "saving" ||
      msg.confirmationState === "confirmed"
    ) {
      return;
    }

    let txToLog: ParsedTransaction = msg.parsed;
    if (editingMessageId === msg.id) {
      const validated = applyEditAndSaveDraft(msg.id);
      if (!validated) return;
      txToLog = validated;
    }

    setMessages((prev) =>
      prev.map((m) =>
        m.id === msg.id && m.sender === "bot"
          ? {
              ...m,
              confirmationState: "saving",
              confirmationError: undefined,
            }
          : m,
      ),
    );

    try {
      await logTransaction(storeId, txToLog);
      trackEvent("whatsapp_transaction_confirmed", {
        store_id: storeId,
        type: txToLog.type,
        amount: txToLog.amount,
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id && m.sender === "bot"
            ? {
                ...m,
                parsed: txToLog,
                confirmationState: "confirmed",
                confirmationError: undefined,
              }
            : m,
        ),
      );
    } catch (err) {
      console.error("Failed to log transaction:", err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id && m.sender === "bot"
            ? {
                ...m,
                confirmationState: "error",
                confirmationError: "Could not save to ledger. Please retry.",
              }
            : m,
        ),
      );
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-white overflow-hidden">
      {/* Dark Slate Chat Header */}
      <div className="bg-slate-900 px-5 py-3.5 flex items-center justify-between border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center shadow-sm text-white">
            <Bot size={20} />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white leading-tight">
              Munim AI
            </h3>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span className="text-xs text-slate-400">
                {isTyping ? "Thinking..." : "Online"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Warm Sand-Tinted Message Area */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 sm:px-5 py-5 space-y-4 bg-[#F6F2E9]"
      >
        {messages.map((msg) => {
          if (msg.sender === "user") {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[82%] bg-indigo-100 border border-indigo-200/70 rounded-2xl rounded-tr-sm px-4 py-2.5 shadow-sm">
                  <p className="text-sm text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                    {msg.text}
                  </p>
                  <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-slate-500">
                    <span>
                      {msg.timestamp.toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                    <span className="inline-flex items-center -space-x-1.5">
                      <Check
                        size={13}
                        className={cn(
                          msg.status === "read"
                            ? "text-indigo-600"
                            : "text-slate-400",
                        )}
                      />
                      <Check
                        size={13}
                        className={cn(
                          msg.status === "read"
                            ? "text-indigo-600"
                            : "text-slate-400",
                        )}
                      />
                    </span>
                  </div>
                </div>
              </div>
            );
          }

          const isError = Boolean(msg.failedPrompt);
          const isEditing = editingMessageId === msg.id && editDraft !== null;
          const badge = msg.parsed
            ? getTransactionTypeBadge(msg.parsed.type)
            : null;

          return (
            <div key={msg.id} className="flex justify-start">
              <div
                className={cn(
                  "max-w-[90%] rounded-2xl rounded-tl-sm px-4 py-3 shadow-sm space-y-3 border",
                  msg.parsed ? "w-full sm:max-w-[400px]" : "",
                  isError
                    ? "bg-rose-50 border-rose-200"
                    : "bg-white border-slate-200/80",
                )}
              >
                <div className="flex items-start gap-2">
                  {isError && (
                    <AlertCircle
                      size={16}
                      className="text-rose-600 shrink-0 mt-0.5"
                    />
                  )}
                  <p
                    className={cn(
                      "text-sm leading-relaxed whitespace-pre-wrap break-words",
                      isError ? "text-rose-900 font-medium" : "text-slate-800",
                    )}
                  >
                    {msg.text}
                  </p>
                </div>

                {/* Error Recovery Retry Button */}
                {isError && msg.failedPrompt && (
                  <div className="pt-1 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleRetry(msg)}
                      disabled={isTyping}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors shadow-sm"
                    >
                      <RotateCcw size={12} />
                      Retry
                    </button>
                  </div>
                )}

                {/* Inline Structured Confirmation Card */}
                {msg.parsed && badge && (
                  <div
                    data-testid="transaction-confirmation-card"
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3"
                  >
                    {isEditing && editDraft ? (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 mb-1">
                              Type
                            </label>
                            <select
                              aria-label="Transaction type"
                              value={editDraft.type}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  type: e.target.value as TransactionType,
                                })
                              }
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            >
                              <option value="sale">Sale</option>
                              <option value="udhaar">Udhaar</option>
                              <option value="payment">Payment</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 mb-1">
                              Amount (₹)
                            </label>
                            <input
                              aria-label="Transaction amount"
                              type="number"
                              min="1"
                              step="any"
                              value={editDraft.amount}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  amount: e.target.value,
                                })
                              }
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Customer
                          </label>
                          <input
                            aria-label="Customer name"
                            type="text"
                            value={editDraft.customerName}
                            onChange={(e) =>
                              setEditDraft({
                                ...editDraft,
                                customerName: e.target.value,
                              })
                            }
                            placeholder="Customer name"
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Items
                          </label>
                          <input
                            aria-label="Transaction items"
                            type="text"
                            value={editDraft.items}
                            onChange={(e) =>
                              setEditDraft({
                                ...editDraft,
                                items: e.target.value,
                              })
                            }
                            placeholder="Items or note"
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          />
                        </div>
                        {editValidationError && (
                          <p className="text-xs text-rose-600 font-medium">
                            {editValidationError}
                          </p>
                        )}
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleConfirmTransaction(msg)}
                            disabled={msg.confirmationState === "saving"}
                            className="flex-1 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors shadow-sm"
                          >
                            Confirm &amp; Log
                          </button>
                          <button
                            type="button"
                            onClick={cancelEditing}
                            className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* Top Row: Type Pill & Amount */}
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold",
                              badge.className,
                            )}
                          >
                            {badge.label}
                          </span>
                          <span className="text-lg font-bold tabular-nums text-slate-900">
                            ₹{msg.parsed.amount.toLocaleString("en-IN")}
                          </span>
                        </div>

                        {/* Second Row: Customer & Items */}
                        <div className="text-xs text-slate-600 space-y-1 border-t border-slate-200/70 pt-2.5">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-slate-500">Customer:</span>
                            <span className="font-medium text-slate-800 text-right">
                              {msg.parsed.customerName || "Walk-in Customer"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-slate-500">Items:</span>
                            <span className="font-medium text-slate-800 text-right">
                              {getTransactionItemsText(msg.parsed)}
                            </span>
                          </div>
                        </div>

                        {/* Bottom Row: Confirm & Edit or Saved Receipt Badge */}
                        {msg.confirmationState === "confirmed" ? (
                          <div
                            data-testid="transaction-logged-badge"
                            className="flex items-center justify-between gap-2 pt-1 text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2"
                          >
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                              <CheckCircle2 size={14} />
                              Logged to ledger
                            </span>
                            <span className="text-[11px] font-medium text-emerald-600">
                              Saved
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-2 pt-1">
                            {msg.confirmationError && (
                              <p className="text-xs text-rose-600 font-medium">
                                {msg.confirmationError}
                              </p>
                            )}
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleConfirmTransaction(msg)}
                                disabled={msg.confirmationState === "saving"}
                                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors shadow-sm"
                              >
                                {msg.confirmationState === "saving" ? (
                                  <>
                                    <Loader2
                                      size={13}
                                      className="animate-spin"
                                    />
                                    Logging...
                                  </>
                                ) : msg.confirmationState === "error" ? (
                                  "Retry Save"
                                ) : (
                                  "Confirm & Log"
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEditing(msg)}
                                disabled={msg.confirmationState === "saving"}
                                className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-xs font-semibold transition-colors"
                              >
                                Edit
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {isTyping && (
          <div className="flex justify-start">
            <div className="bg-white border border-slate-200/80 px-4 py-2.5 rounded-2xl rounded-tl-sm shadow-sm inline-flex items-center gap-2.5">
              <span className="text-xs font-medium text-slate-500">
                Munim is typing
              </span>
              <div className="flex gap-1">
                <div className="w-1.5 h-1.5 bg-indigo-600 rounded-full animate-bounce" />
                <div className="w-1.5 h-1.5 bg-indigo-600 rounded-full animate-bounce [animation-delay:0.15s]" />
                <div className="w-1.5 h-1.5 bg-indigo-600 rounded-full animate-bounce [animation-delay:0.3s]" />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom White Message Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="bg-white px-4 py-3 border-t border-slate-200 flex items-center gap-2.5 shrink-0"
      >
        <label className="sr-only" htmlFor={`munim-command-input-${storeId}`}>
          Type your command
        </label>
        <input
          id={`munim-command-input-${storeId}`}
          type="text"
          value={input}
          disabled={isTyping}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!isTyping) {
                handleSend();
              }
            }
          }}
          placeholder="Type your command (e.g. Sales, Udhaar, Query)..."
          className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60 disabled:cursor-not-allowed"
        />
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label="Send message"
          onClick={handleSend}
          disabled={isTyping || !input.trim()}
          className="w-10 h-10 shrink-0 rounded-lg bg-slate-900 hover:bg-slate-800 text-white flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed p-0"
        >
          {isTyping ? (
            <Loader2 size={16} aria-hidden="true" className="animate-spin" />
          ) : (
            <Send size={16} aria-hidden="true" />
          )}
        </Button>
      </form>
    </div>
  );
};
