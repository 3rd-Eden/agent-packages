/** @file Development types for the optional fm-decisions client. */
declare module 'fm-decisions' {
  /** Input used by the local package judge. */
  interface GenerationOptions {
    /** Instructions for the on-device model. */
    system: string;
    /** Serialized task and candidate descriptions. */
    prompt: string;
    /** JSON schema that constrains the response. */
    schema: Record<string, unknown>;
    /** Signal that cancels local generation. */
    signal: AbortSignal;
  }

  /**
   * Request a structured response from the local model.
   * @param options - Instructions, public data, schema and cancellation signal.
   * @returns Generated fields to validate against the candidate list.
   */
  export function generateJson(options: GenerationOptions): Promise<Record<string, unknown>>;
}
