import { ARCA_ERROR_EXPLANATIONS } from "./constants";

export interface ArcaIssue {
  code: number;
  message: string;
  friendlyMessage?: string;
}

export class ArcaError extends Error {
  readonly code?: string | number;

  constructor(message: string, options?: { code?: string | number; cause?: unknown }) {
    super(message, { cause: options?.cause });
    this.name = "ArcaError";
    this.code = options?.code;
  }
}

export class ArcaTransportError extends ArcaError {
  readonly statusCode?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    options?: { statusCode?: number; retryable?: boolean; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "ArcaTransportError";
    this.statusCode = options?.statusCode;
    this.retryable = options?.retryable ?? true;
  }
}

export class ArcaSoapFaultError extends ArcaError {
  readonly faultCode: string;
  readonly faultString: string;

  constructor(faultCode: string, faultString: string) {
    super(`SOAP Fault [${faultCode}]: ${faultString}`, { code: faultCode });
    this.name = "ArcaSoapFaultError";
    this.faultCode = faultCode;
    this.faultString = faultString;
  }
}

export class ArcaValidationError extends ArcaError {
  readonly issues: ArcaIssue[];

  constructor(message: string, issues: ArcaIssue[]) {
    super(message, { code: issues[0]?.code });
    this.name = "ArcaValidationError";
    this.issues = issues;
  }
}

export function enrichArcaIssue(code: number, message: string): ArcaIssue {
  const friendlyMessage = ARCA_ERROR_EXPLANATIONS[code];
  return friendlyMessage ? { code, message, friendlyMessage } : { code, message };
}
