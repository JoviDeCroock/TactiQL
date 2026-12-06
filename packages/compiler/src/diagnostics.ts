export type Severity = 'error' | 'warning';

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  file: string;
  /** UTF-16 offsets into the file's text. */
  start: number;
  end: number;
  line: number;
  column: number;
}

export function formatDiagnostic(diagnostic: Diagnostic, cwd?: string): string {
  let file = diagnostic.file;
  if (cwd && file.startsWith(cwd)) file = file.slice(cwd.length).replace(/^[\\/]/, '');
  return `${file}:${diagnostic.line}:${diagnostic.column} - ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`;
}

export const codes = {
  untraceable: 'NOGQL1001',
  argsNotCalled: 'NOGQL1002',
  argsNotLiteral: 'NOGQL1003',
  notHoistable: 'NOGQL1004',
  dynamicInFragment: 'NOGQL1005',
  anonymousFragment: 'NOGQL1006',
  slotNotTraceable: 'NOGQL1007',
  typeCondition: 'NOGQL1008',
  notKnownWhenSent: 'NOGQL1009',
  executorNotCalled: 'NOGQL1010',
  missingArgument: 'NOGQL1011',
  unknownArgument: 'NOGQL1012',
  computedKey: 'NOGQL1013',
  responseKeyCollision: 'NOGQL1014',
  guardNotHoistable: 'NOGQL1015',
  structuralArguments: 'NOGQL1016',
  structuralDepth: 'NOGQL1017',
  callbackData: 'NOGQL1018',
  duplicateName: 'NOGQL2001',
  fragmentCycle: 'NOGQL2002',
  invalidDocument: 'NOGQL2003',
  missingFragment: 'NOGQL2004',
  argumentConflict: 'NOGQL2005',
} as const;
