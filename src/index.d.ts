export type ContextType =
  | "system"
  | "developer"
  | "task"
  | "message"
  | "tool"
  | "document"
  | "memory"
  | "file"
  | string;

export interface ContextItem {
  id?: string;
  type?: ContextType;
  role?: string;
  source?: string;
  trusted?: boolean;
  text?: string;
  content?: string;
  output?: string;
  metadata?: Record<string, unknown>;
}

export interface ContextInput {
  system?: string;
  systemPrompt?: string;
  developer?: string;
  developerPrompt?: string;
  currentTask?: string;
  task?: string;
  items?: ContextItem[];
  messages?: ContextItem[];
  tools?: ContextItem[];
  toolOutputs?: ContextItem[];
  documents?: ContextItem[];
  docs?: ContextItem[];
  retrievedDocs?: ContextItem[];
  memory?: ContextItem[];
  memories?: ContextItem[];
  files?: ContextItem[];
}

export interface ModelProfile {
  name?: string;
  charsPerToken?: number;
  maxItemShare?: number;
  minItemChars?: number;
  maxItems?: number;
  mode?: "balanced" | "direct" | string;
}

export type ModelProfileName = "default" | "gemini" | "openai" | "anthropic" | "small" | "tiny" | string;

export interface OptimizeOptions {
  task?: string;
  budget?: number;
  budgetTokens?: number;
  budgetChars?: number;
  profile?: ModelProfileName | ModelProfile;
}

export interface OptimizeRequest extends OptimizeOptions {
  context: ContextInput | string | ContextItem[];
}

export interface ContextIssue {
  type: "contradiction" | "injection" | "duplicate" | "stale" | "buried" | "irrelevant" | string;
  severity: "low" | "medium" | "high" | string;
  message: string;
  evidence?: string[];
  items?: string[];
  score?: number;
  tokenWaste?: number;
}

export interface AnalysisReport {
  version: string;
  task: string;
  qualityScore: number;
  tokenCount: number;
  itemCount: number;
  estimatedTokenWaste: number;
  counts: Record<string, number>;
  issues: ContextIssue[];
  recommendedDrops: string[];
  items: Array<{
    id: string;
    type: string;
    source: string;
    tokens: number;
    trusted: boolean;
    relevance: number;
  }>;
}

export interface OptimizedContext {
  version: string;
  task: string;
  profile: string;
  budgetTokens: number | null;
  budgetChars: number | null;
  packet: string;
  packetChars: number;
  packetTokens: number;
  messages: Array<{ role: "user"; content: string }>;
  risk: {
    promptInjection: number;
    contradictions: number;
    stale: number;
  };
  status: "ok" | "needs_review";
  before: AnalysisReport;
  after: AnalysisReport;
  selected: Array<{
    id: string;
    source: string;
    type: string;
    relevance: number;
    risk: number;
    score: number;
    chars: number;
  }>;
  dropped: Array<{ id: string; reason: string }>;
}

export const MODEL_PROFILES: Record<string, Required<ModelProfile>>;

export function analyzeContext(input: ContextInput | string | ContextItem[], options?: OptimizeOptions): AnalysisReport;
export function cleanContext(input: ContextInput | string | ContextItem[], report: AnalysisReport): ContextInput;
export function createContext(input: ContextInput | OptimizeRequest, options?: OptimizeOptions): ContextInput;
export function estimateTokens(text: string): number;
export function estimateTokensForProfile(text: string, profile?: ModelProfileName | ModelProfile): number;
export function formatReport(report: AnalysisReport, afterReport?: AnalysisReport | null): string;
export function fromLangChainDocs(docs: unknown[], options?: OptimizeOptions): ContextInput;
export function fromLlamaIndexNodes(nodes: unknown[], options?: OptimizeOptions): ContextInput;
export function fromOpenAIMessages(messages: Array<{ role?: string; content?: unknown; id?: string; name?: string }>, options?: OptimizeOptions): ContextInput;
export function fromVercelMessages(messages: Array<{ role?: string; content?: unknown; id?: string; name?: string }>, options?: OptimizeOptions): ContextInput;
export function loadContextFromFiles(filesOrObjects: Array<string | { name?: string; content?: string }>, task?: string): ContextInput;
export function normalizeContext(input: ContextInput | string | ContextItem[], options?: OptimizeOptions): { items: Required<ContextItem>[]; currentTask: string };
export function optimizeContext(input: ContextInput | OptimizeRequest | string | ContextItem[], options?: OptimizeOptions): OptimizedContext;
export function resolveProfile(profile?: ModelProfileName | ModelProfile): Required<ModelProfile>;
export function scoreRelevance(text: string, task: string): number;

