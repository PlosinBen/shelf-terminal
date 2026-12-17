import path from 'node:path';
import { app } from 'electron';
import { WEB_ORIGIN_LABEL_MAX_LENGTH, type WebOriginLabels } from '@shared/web-session';
import { VersionedDocumentError, VersionedFile, writeAtomic } from './storage/versioned-file';
import { parseHttpOrigin } from './web-session-helpers';

function normalizeLabel(label: unknown): string {
  if (typeof label !== 'string') throw new Error('Display name must be text');
  const trimmed = label.trim();
  if (trimmed.length > WEB_ORIGIN_LABEL_MAX_LENGTH) {
    throw new Error(`Display name must be at most ${WEB_ORIGIN_LABEL_MAX_LENGTH} characters`);
  }
  return trimmed;
}

function decodeLabels(value: unknown): WebOriginLabels {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new VersionedDocumentError('schema', 'Expected a map of Web origins to display names');
  }
  const labels: WebOriginLabels = {};
  for (const [key, name] of Object.entries(value)) {
    const origin = parseHttpOrigin(key)?.origin;
    if (!origin) throw new VersionedDocumentError('schema', 'Invalid Web origin in display names');
    const label = normalizeLabel(name);
    if (label) labels[origin] = label;
  }
  return labels;
}

const labelsFile = new VersionedFile<WebOriginLabels, WebOriginLabels>({
  version: 1,
  payloadKey: 'labels',
  indentation: 2,
  decode: envelope => decodeLabels(envelope.labels),
  migrateUnversioned: decodeLabels,
  encode: labels => labels,
});

function labelsPath(): string {
  return path.join(app.getPath('userData'), 'web-origin-labels.json');
}

export function listOriginLabels(): WebOriginLabels {
  return labelsFile.readSync(labelsPath()) ?? {};
}

export function setOriginLabel(input: unknown, value: unknown): WebOriginLabels {
  const origin = typeof input === 'string' ? parseHttpOrigin(input)?.origin : undefined;
  if (!origin) throw new Error('Invalid Web origin');
  const label = normalizeLabel(value);
  const labels = listOriginLabels();
  if (label) labels[origin] = label;
  else delete labels[origin];
  const result = writeAtomic(labelsPath(), labelsFile.encode(labels), 'replace', { sync: true });
  if (!result.ok) throw result.error.cause;
  return labels;
}
