/**
 * Image lane admission.
 *
 * Two Chat Completions lanes are live-measured, both at the MaaS endpoint host
 * `token-plan.maas.qwencloudapi.com` with model `deepseek-v4.1-flash-1017`:
 *
 * - stage 0 probe: one account configured as `provider=deepseek` (model id was
 *   not in the account's model list);
 * - 2026-12-04 probe: one account configured as `provider=qwencloud` at the same
 *   endpoint with the same model. A 64x64 PNG plus "只回复 OK" returned HTTP 200,
 *   the assistant replied `OK`, and usage reported `image_tokens: 184`.
 * - The `-1214` snapshot was reported working with image input on the same MaaS
 *   lane, so both dated snapshots are admitted explicitly.
 *
 * The measured identity is the wire lane: endpoint host + model. The local
 * account type only decides which client shape is sent, and both shapes carry
 * the same image parts; keying admission on the label alone refused a working
 * lane because of how the account happened to be created. Any other endpoint or
 * model (Qwen-VL elsewhere, DeepSeek's public API, Anthropic Messages) was never
 * measured and stays unverified.
 *
 * Policy: a lane is `supported` when the protocol can carry image parts and
 * either the user declared this source+model as a vision lane or the lane was
 * live-measured. The protocol hard block wins over any declaration: an
 * `openai-responses` lane has no image projection, so it stays `unsupported`
 * even when declared. Every other lane is `unverified` and refuses to *send*
 * this turn's new images; images already in history degrade to placeholder
 * text so a text-only turn still works.
 */
export type ImageLaneCapability = 'supported' | 'unverified' | 'unsupported';

export type ImageLaneReasonCode =
  | 'image_lane_measured'
  | 'image_lane_user_declared'
  | 'image_lane_unverified'
  | 'image_lane_unsupported';

export interface ImageLaneDecision {
  capability: ImageLaneCapability;
  /** Stable code for UI copy lookup; `reason` is the host-side fallback text. */
  reasonCode: ImageLaneReasonCode;
  reason: { zh: string; en: string };
}

/** Every live-measured lane, keyed by account type + endpoint host + model. */
export const MEASURED_IMAGE_LANES = [
  { provider: 'deepseek', baseUrlHost: 'token-plan.maas.qwencloudapi.com', modelId: 'deepseek-v4.1-flash-1017' },
  { provider: 'qwencloud', baseUrlHost: 'token-plan.maas.qwencloudapi.com', modelId: 'deepseek-v4.1-flash-1017' },
  { provider: 'deepseek', baseUrlHost: 'token-plan.maas.qwencloudapi.com', modelId: 'deepseek-v4.1-flash-1214' },
  { provider: 'qwencloud', baseUrlHost: 'token-plan.maas.qwencloudapi.com', modelId: 'deepseek-v4.1-flash-1214' }
] as const;

const MEASURED_REASON = {
  zh: '该来源与端点是实测过的图片通道。',
  en: 'This source and endpoint is a lane measured with images.'
};

const USER_DECLARED_REASON = {
  zh: '该模型已被声明为视觉通道。',
  en: 'This model is declared by the user as a vision lane.'
};

const UNVERIFIED_REASON = {
  zh: '该模型通道未实测图片支持，本轮新增图片未发送。请切换到已实测通道，或移除图片后重发。',
  en: 'This lane has not been measured with images, so this turn\'s new images were not sent. Switch to the measured lane or resend without images.'
};

const UNSUPPORTED_REASON = {
  zh: '该协议通道在 v1 不支持图片，本轮新增图片未发送。',
  en: 'This protocol lane does not support images in v1, so this turn\'s new images were not sent.'
};

/** Deterministic lane decision: same provider/protocol/endpoint/model, same
 * capability. No probe is repeated and no request is ever made here. */
export function resolveImageLaneCapability(input: {
  provider?: string | null;
  protocol?: string | null;
  baseUrl?: string | null;
  modelId?: string | null;
  /** User-declared VL switch for this source + model. */
  declaredVision?: boolean;
}): ImageLaneDecision {
  const provider = (input.provider ?? '').trim().toLowerCase();
  const protocol = (input.protocol ?? '').trim().toLowerCase();
  if (protocol === 'openai-responses' || provider === 'openai-responses') {
    return { capability: 'unsupported', reasonCode: 'image_lane_unsupported', reason: UNSUPPORTED_REASON };
  }
  // Priority: protocol hard block -> user declaration -> measured whitelist ->
  // unverified. A declaration can only lift a lane that already projects image
  // parts, which is every lane that survived the hard block above.
  if (input.declaredVision === true) {
    return { capability: 'supported', reasonCode: 'image_lane_user_declared', reason: USER_DECLARED_REASON };
  }
  if (protocol === 'anthropic-messages' || provider === 'anthropic-compatible') {
    return { capability: 'unverified', reasonCode: 'image_lane_unverified', reason: UNVERIFIED_REASON };
  }
  const host = endpointHost(input.baseUrl);
  const modelId = (input.modelId ?? '').trim();
  const measured = MEASURED_IMAGE_LANES.some((lane) => lane.provider === provider
    && lane.baseUrlHost === host
    && lane.modelId === modelId);
  return measured
    ? { capability: 'supported', reasonCode: 'image_lane_measured', reason: MEASURED_REASON }
    : { capability: 'unverified', reasonCode: 'image_lane_unverified', reason: UNVERIFIED_REASON };
}

/** True when this turn carries new images and the lane may not send them. */
export function refusesNewImages(decision: ImageLaneDecision, hasNewImages: boolean): boolean {
  return hasNewImages && decision.capability !== 'supported';
}

function endpointHost(baseUrl: string | null | undefined): string {
  const raw = (baseUrl ?? '').trim();
  if (!raw) {
    return '';
  }
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).host.toLowerCase();
  } catch {
    return '';
  }
}
