import {
  AssessmentSchema,
  UploadUrlSchema,
  UsageSchema,
  VoiceEligibilitySchema,
  type Assessment,
  type CreateAssessmentRequest,
  type UploadUrlRequest,
} from "@loopedu/shared";
import { ApiRequestError } from "./api";
import { authed } from "./auth";

// Phản hồi {ok:true} không cần kiểm tra thêm: lỗi đã được apiRequest ném ra.
const ignore = { parse: () => undefined };

export const getEligibility = () => authed("GET", "/consents", undefined, VoiceEligibilitySchema);
export const setConsent = (action: "grant" | "revoke", policyVersion: string) =>
  authed("POST", "/consents", { action, policyVersion }, VoiceEligibilitySchema);
export const getUsage = () => authed("GET", "/usage", undefined, UsageSchema);
export const getAssessment = (id: string) => authed("GET", `/assessments/${id}`, undefined, AssessmentSchema);
export const reportAssessment = (id: string, reason: string) =>
  authed("POST", `/assessments/${id}/report`, { reason }, ignore);
export const deleteVoiceData = () => authed("DELETE", "/me/voice-data", undefined, { parse: (d: unknown) => d as { deletedAudio: number } });

/** Where a recording belongs: a practice session, or a review task started at a support level. */
export type VoiceTarget = Pick<UploadUrlRequest, "practiceSessionId" | "reviewTaskId" | "supportLevel">;

/**
 * Upload a finished WAV and start scoring: upload URL → direct PUT to the bucket → create the job. The idempotency key
 * is chosen once per recording, so a retry after a network error returns the same job and charges once.
 */
export async function submitRecording(wav: Blob, target: VoiceTarget, idempotencyKey: string): Promise<Assessment> {
  const slot = await authed("POST", "/assessments/upload-url", { ...target, mime: wav.type, sizeBytes: wav.size } satisfies UploadUrlRequest, UploadUrlSchema);
  let put: Response;
  try {
    put = await fetch(slot.uploadUrl, { method: slot.method, headers: slot.headers, body: wav });
  } catch {
    throw new ApiRequestError("NETWORK", "Không tải được bản ghi lên");
  }
  if (!put.ok) throw new ApiRequestError("SERVER", `Tải bản ghi lên thất bại (HTTP ${put.status})`);
  return authed("POST", "/assessments", { ...target, audioAssetId: slot.audioAssetId, idempotencyKey } satisfies CreateAssessmentRequest, AssessmentSchema);
}
