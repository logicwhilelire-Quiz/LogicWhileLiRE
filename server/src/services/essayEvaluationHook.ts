/**
 * Pluggable AI Essay & Subjective Evaluation Hook
 * Allows attaching an external LLM/rubric evaluator later without changing
 * grading persistence or admin UI contracts.
 */

export interface AiEssayEvaluationInput {
  attemptId: string;
  examCode: string;
  questionId: string;
  prompt: string;
  responseText: string;
  wordCount: number;
  maxMarks: number;
  wordLimitMin?: number;
  wordLimitMax?: number;
  rubricHint?: string;
}

export interface AiEssayEvaluationOutput {
  hookReady: boolean;
  provider: string;
  suggestedScore: number;
  maxMarks: number;
  feedback: string;
  criteria?: Record<string, number>;
  confidence?: number;
}

export type AiEssayEvaluatorFn = (
  input: AiEssayEvaluationInput
) => Promise<AiEssayEvaluationOutput>;

let registeredEvaluator: AiEssayEvaluatorFn | null = null;

export function registerAiEssayEvaluator(fn: AiEssayEvaluatorFn | null): void {
  registeredEvaluator = fn;
}

export function isAiEvaluatorRegistered(): boolean {
  return registeredEvaluator !== null;
}

export async function runAiEvaluationHook(
  input: AiEssayEvaluationInput
): Promise<AiEssayEvaluationOutput> {
  if (registeredEvaluator) {
    return registeredEvaluator(input);
  }

  // Deterministic heuristic baseline when no external AI model hook is registered yet
  const words = input.wordCount;
  const minW = input.wordLimitMin ?? 150;
  const maxW = input.wordLimitMax ?? 200;
  const trimmed = input.responseText.trim();

  if (!trimmed) {
    return {
      hookReady: true,
      provider: 'placeholder-hook-v1',
      suggestedScore: 0,
      maxMarks: input.maxMarks,
      feedback: 'No essay response submitted.',
      confidence: 1,
    };
  }

  let lengthNote = `Word count (${words}) is within target range (${minW}-${maxW}).`;
  if (words < minW) {
    lengthNote = `Below minimum word target (${words}/${minW} words).`;
  } else if (maxW > 0 && words > maxW) {
    lengthNote = `Exceeds maximum word target (${words}/${maxW} words).`;
  }

  return {
    hookReady: true,
    provider: 'placeholder-hook-v1',
    suggestedScore: 0,
    maxMarks: input.maxMarks,
    feedback: `AI evaluator hook ready (no model configured yet). ${lengthNote} Please assign final marks & remarks manually.`,
    confidence: 0,
  };
}
