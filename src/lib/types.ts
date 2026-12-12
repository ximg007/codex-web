export type { RequestId } from "./protocol/generated/RequestId";
export type { ClientInfo } from "./protocol/generated/ClientInfo";
export type { InitializeParams } from "./protocol/generated/InitializeParams";
export type { InitializeResponse } from "./protocol/generated/InitializeResponse";
export type { ReasoningEffort } from "./protocol/generated/ReasoningEffort";
export type { ServerNotification as GeneratedServerNotification } from "./protocol/generated/ServerNotification";
export type { ServerRequest as GeneratedServerRequest } from "./protocol/generated/ServerRequest";

export type { AskForApproval } from "./protocol/generated/v2/AskForApproval";
export type { SandboxMode } from "./protocol/generated/v2/SandboxMode";
export type { SandboxPolicy } from "./protocol/generated/v2/SandboxPolicy";
export type { Thread } from "./protocol/generated/v2/Thread";
export type { ThreadStatus } from "./protocol/generated/v2/ThreadStatus";
export type { Turn } from "./protocol/generated/v2/Turn";
export type { TurnStatus } from "./protocol/generated/v2/TurnStatus";
export type { TurnError } from "./protocol/generated/v2/TurnError";
export type { UserInput } from "./protocol/generated/v2/UserInput";
export type { ThreadItem } from "./protocol/generated/v2/ThreadItem";
export type { CommandExecutionStatus } from "./protocol/generated/v2/CommandExecutionStatus";
export type { CommandAction } from "./protocol/generated/v2/CommandAction";
export type { FileUpdateChange } from "./protocol/generated/v2/FileUpdateChange";
export type { PatchChangeKind } from "./protocol/generated/v2/PatchChangeKind";
export type { PatchApplyStatus } from "./protocol/generated/v2/PatchApplyStatus";
export type { ThreadStartParams } from "./protocol/generated/v2/ThreadStartParams";
export type { ThreadStartResponse } from "./protocol/generated/v2/ThreadStartResponse";
export type { ThreadResumeParams } from "./protocol/generated/v2/ThreadResumeParams";
export type { ThreadResumeResponse } from "./protocol/generated/v2/ThreadResumeResponse";
export type { ThreadForkParams } from "./protocol/generated/v2/ThreadForkParams";
export type { ThreadForkResponse } from "./protocol/generated/v2/ThreadForkResponse";
export type { ThreadListParams } from "./protocol/generated/v2/ThreadListParams";
export type { ThreadListResponse } from "./protocol/generated/v2/ThreadListResponse";
export type { ThreadReadParams } from "./protocol/generated/v2/ThreadReadParams";
export type { ThreadReadResponse } from "./protocol/generated/v2/ThreadReadResponse";
export type { TurnStartParams } from "./protocol/generated/v2/TurnStartParams";
export type { TurnStartResponse } from "./protocol/generated/v2/TurnStartResponse";
export type { TurnSteerParams } from "./protocol/generated/v2/TurnSteerParams";
export type { TurnSteerResponse } from "./protocol/generated/v2/TurnSteerResponse";
export type { TurnInterruptParams } from "./protocol/generated/v2/TurnInterruptParams";
export type { Model } from "./protocol/generated/v2/Model";
export type { ModelListResponse } from "./protocol/generated/v2/ModelListResponse";
export type { ReasoningEffortOption } from "./protocol/generated/v2/ReasoningEffortOption";
export type { ThreadTokenUsage } from "./protocol/generated/v2/ThreadTokenUsage";
export type { TokenUsageBreakdown } from "./protocol/generated/v2/TokenUsageBreakdown";
export type { TurnPlanStep } from "./protocol/generated/v2/TurnPlanStep";
export type { TurnPlanStepStatus } from "./protocol/generated/v2/TurnPlanStepStatus";
export type { CommandExecutionRequestApprovalParams } from "./protocol/generated/v2/CommandExecutionRequestApprovalParams";
export type { CommandExecutionRequestApprovalResponse } from "./protocol/generated/v2/CommandExecutionRequestApprovalResponse";
export type { CommandExecutionApprovalDecision } from "./protocol/generated/v2/CommandExecutionApprovalDecision";
export type { FileChangeRequestApprovalParams } from "./protocol/generated/v2/FileChangeRequestApprovalParams";
export type { FileChangeRequestApprovalResponse } from "./protocol/generated/v2/FileChangeRequestApprovalResponse";
export type { FileChangeApprovalDecision } from "./protocol/generated/v2/FileChangeApprovalDecision";
export type { PermissionsRequestApprovalParams } from "./protocol/generated/v2/PermissionsRequestApprovalParams";
export type { PermissionsRequestApprovalResponse } from "./protocol/generated/v2/PermissionsRequestApprovalResponse";
export type { ToolRequestUserInputParams } from "./protocol/generated/v2/ToolRequestUserInputParams";
export type { ToolRequestUserInputQuestion } from "./protocol/generated/v2/ToolRequestUserInputQuestion";
export type { ToolRequestUserInputResponse } from "./protocol/generated/v2/ToolRequestUserInputResponse";
export type { ToolRequestUserInputAnswer } from "./protocol/generated/v2/ToolRequestUserInputAnswer";
export type { ConfigReadResponse } from "./protocol/generated/v2/ConfigReadResponse";
export type { GetAccountRateLimitsResponse } from "./protocol/generated/v2/GetAccountRateLimitsResponse";
export type { RateLimitSnapshot } from "./protocol/generated/v2/RateLimitSnapshot";
export type { RateLimitWindow } from "./protocol/generated/v2/RateLimitWindow";
export type { SkillsListParams } from "./protocol/generated/v2/SkillsListParams";
export type { SkillsListResponse } from "./protocol/generated/v2/SkillsListResponse";
export type { SkillsListEntry } from "./protocol/generated/v2/SkillsListEntry";
export type { SkillMetadata } from "./protocol/generated/v2/SkillMetadata";
export type { SkillsConfigWriteParams } from "./protocol/generated/v2/SkillsConfigWriteParams";
export type { ListMcpServerStatusResponse } from "./protocol/generated/v2/ListMcpServerStatusResponse";
export type { McpServerStatus } from "./protocol/generated/v2/McpServerStatus";
export type { McpServerConnectionStatus } from "./protocol/generated/v2/McpServerConnectionStatus";
export type { FuzzyFileSearchResponse } from "./protocol/generated/FuzzyFileSearchResponse";
export type { FuzzyFileSearchResult } from "./protocol/generated/FuzzyFileSearchResult";
export type { ReviewTarget } from "./protocol/generated/v2/ReviewTarget";
export type { ReviewStartResponse } from "./protocol/generated/v2/ReviewStartResponse";
export type { ThreadRevertResponse } from "./protocol/generated/v2/ThreadRevertResponse";
export type { FsCreateDirectoryParams } from "./protocol/generated/v2/FsCreateDirectoryParams";
export type { FsWriteFileParams } from "./protocol/generated/v2/FsWriteFileParams";
export type { FsRemoveParams } from "./protocol/generated/v2/FsRemoveParams";
export type { McpServerElicitationRequestParams } from "./protocol/generated/v2/McpServerElicitationRequestParams";
export type { McpServerElicitationRequestResponse } from "./protocol/generated/v2/McpServerElicitationRequestResponse";
export type { McpServerElicitationAction } from "./protocol/generated/v2/McpServerElicitationAction";
export type { McpElicitationSchema } from "./protocol/generated/v2/McpElicitationSchema";
export type { McpElicitationPrimitiveSchema } from "./protocol/generated/v2/McpElicitationPrimitiveSchema";
export type { ThreadGoal } from "./protocol/generated/v2/ThreadGoal";
export type { ThreadGoalStatus } from "./protocol/generated/v2/ThreadGoalStatus";
export type { ThreadGoalMutationOrigin } from "./protocol/generated/v2/ThreadGoalMutationOrigin";
export type { ThreadGoalGetResponse } from "./protocol/generated/v2/ThreadGoalGetResponse";
export type { ThreadGoalSetResponse } from "./protocol/generated/v2/ThreadGoalSetResponse";
export type { ThreadGoalClearResponse } from "./protocol/generated/v2/ThreadGoalClearResponse";
export type { ThreadSection } from "./protocol/generated/v2/ThreadSection";
export type { ThreadSectionListResponse } from "./protocol/generated/v2/ThreadSectionListResponse";
export type { ThreadSectionCreateResponse } from "./protocol/generated/v2/ThreadSectionCreateResponse";
export type { ModelReroutedNotification } from "./protocol/generated/v2/ModelReroutedNotification";
export type { AuthRecoveryNotification } from "./protocol/generated/v2/AuthRecoveryNotification";
export type { GuardianWarningNotification } from "./protocol/generated/v2/GuardianWarningNotification";
export type { ThreadTurnsListParams } from "./protocol/generated/v2/ThreadTurnsListParams";
export type { ThreadTurnsListResponse } from "./protocol/generated/v2/ThreadTurnsListResponse";
export type { ThreadTurnsListTurn } from "./protocol/generated/v2/ThreadTurnsListTurn";
export type { TurnItemsView } from "./protocol/generated/v2/TurnItemsView";
export type { SortDirection } from "./protocol/generated/v2/SortDirection";
export type { HookRunSummary } from "./protocol/generated/v2/HookRunSummary";
export type { HookRunStatus } from "./protocol/generated/v2/HookRunStatus";
export type { HookOutputEntry } from "./protocol/generated/v2/HookOutputEntry";
export type { HookStartedNotification } from "./protocol/generated/v2/HookStartedNotification";
export type { HookCompletedNotification } from "./protocol/generated/v2/HookCompletedNotification";
export type { GuardianApprovalReview } from "./protocol/generated/v2/GuardianApprovalReview";
export type { GuardianApprovalReviewAction } from "./protocol/generated/v2/GuardianApprovalReviewAction";
export type { GuardianApprovalReviewStatus } from "./protocol/generated/v2/GuardianApprovalReviewStatus";
export type { GuardianRiskLevel } from "./protocol/generated/v2/GuardianRiskLevel";
export type { ThreadPredictionResult } from "./protocol/generated/v2/ThreadPredictionResult";
export type { ThreadPredictionUpdatedNotification } from "./protocol/generated/v2/ThreadPredictionUpdatedNotification";
export type { ThreadReadState } from "./protocol/generated/v2/ThreadReadState";
export type { ThreadReadStateChangedNotification } from "./protocol/generated/v2/ThreadReadStateChangedNotification";
export type { GitDiffToRemoteResponse } from "./protocol/generated/GitDiffToRemoteResponse";
export type { GetConversationSummaryResponse } from "./protocol/generated/GetConversationSummaryResponse";
export type { ConversationSummary } from "./protocol/generated/ConversationSummary";

import type { RequestId } from "./protocol/generated/RequestId";

export interface ClientRequestEnvelope {
  jsonrpc: "2.0";
  method: string;
  id: RequestId;
  params: unknown;
}

export interface ClientResponseEnvelope {
  jsonrpc: "2.0";
  id: RequestId;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface ServerNotificationEnvelope {
  jsonrpc: "2.0";
  method: string;
  params: unknown;
}

export interface ServerRequestEnvelope {
  jsonrpc: "2.0";
  method: string;
  id: RequestId;
  params: unknown;
}

export type ServerMessage =
  | ServerNotificationEnvelope
  | ServerRequestEnvelope
  | ClientResponseEnvelope;

export interface PendingServerRequest {
  requestId: RequestId;
  method: string;
  params: unknown;
  threadId?: string | null;
  receivedAtMs?: number;
}
