import type { GatewayStore } from "./store.d.mts";

export function resolveDefaultSkillsRoot(): string;
export function resolveDefaultMemoryNotesRoot(): string;

export class EpisodeExtractor {
  constructor(opts: {
    store: GatewayStore;
    onEpisode?: (episode: Record<string, unknown>) => void;
  });
  extractForRun(
    runId: string,
    opts?: { fallbackIntent?: string | null; fallbackCwd?: string | null },
  ): Record<string, unknown> | null;
}

export class EvolutionDistiller {
  skillsRoot: string;
  memoryNotesRoot: string;
  constructor(opts: {
    store: GatewayStore;
    skillsRoot?: string;
    memoryNotesRoot?: string;
    onCandidate?: (candidate: Record<string, unknown>) => void;
  });
  distill(opts?: { cwd?: string | null; minEpisodes?: number }): {
    created: Array<Record<string, unknown>>;
    scannedEpisodes: number;
  };
  evaluateCandidate(candidateId: string): Record<string, unknown> | null;
  applyCandidate(candidateId: string): Record<string, unknown>;
  rejectCandidate(candidateId: string): Record<string, unknown> | null;
}
