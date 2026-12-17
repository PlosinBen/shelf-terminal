import { useEffect, useState } from 'react';
import { AGENT_REPLY_IMAGE_CONCURRENCY, type AgentReplyImage } from '@shared/agent-reply-image';
import { HistoryImage } from './HistoryImage';

const pending = new Map<string, { request: Promise<AgentReplyImage | null>; consumers: Set<AbortSignal> }>();
const waiting: Array<() => void> = [];
let active = 0;
const maxMountedBytes = 64 * 1024 * 1024;
const maxMountedPixels = 32 * 1024 * 1024;
let mountedBytes = 0;
let mountedPixels = 0;

function requestImage(tabId: string, reference: string, signal: AbortSignal): Promise<AgentReplyImage | null> {
  const key = JSON.stringify([tabId, reference]);
  const existing = pending.get(key);
  if (existing) {
    existing.consumers.add(signal);
    return existing.request;
  }
  if (waiting.length >= 32) return Promise.resolve(null);

  const consumers = new Set([signal]);
  const request = new Promise<AgentReplyImage | null>(resolve => {
    async function start() {
      try {
        const needed = Array.from(consumers).some(consumer => !consumer.aborted);
        resolve(needed ? await window.shelfApi.agent.readReplyImage(tabId, reference) : null);
      } catch {
        resolve(null);
      } finally {
        const next = waiting.shift();
        if (next) next();
        else active--;
      }
    }
    if (active >= AGENT_REPLY_IMAGE_CONCURRENCY) waiting.push(start);
    else {
      active++;
      void start();
    }
  }).finally(() => pending.delete(key));
  pending.set(key, { request, consumers });
  return request;
}

interface Props {
  tabId: string;
  reference: string;
  alt: string;
  host: HTMLElement;
}

export function ReplyImage({ tabId, reference, alt, host }: Props) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    let bytes = 0;
    let pixels = 0;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void requestImage(tabId, reference, controller.signal).then(image => {
        if (!image || controller.signal.aborted || mountedBytes + image.bytes.byteLength > maxMountedBytes
          || mountedPixels + image.pixels > maxMountedPixels) return;
        objectUrl = URL.createObjectURL(new Blob([image.bytes], { type: image.type }));
        bytes = image.bytes.byteLength;
        pixels = image.pixels;
        mountedBytes += bytes;
        mountedPixels += pixels;
        setUrl(objectUrl);
      });
    });
    observer.observe(host);
    return () => {
      controller.abort();
      observer.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      mountedBytes -= bytes;
      mountedPixels -= pixels;
    };
  }, [tabId, reference, host]);

  if (!url) return null;
  return <span className="reply-markdown-image">
    {host.closest('a')
      ? <img src={url} className="agent-msg-image" alt={alt} />
      : <HistoryImage url={url} thumbnailAlt={alt} title={alt || 'Image'} />}
  </span>;
}
