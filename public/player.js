// Talks to the YouTube player inside its frame, using the same messages as YouTube's
// own player script, without having to load that script into the site. If YouTube never
// answers, the video still plays fine. It just won't remember your spot or play the next one.
const HOME = 'https://www.youtube-nocookie.com';

export const playerUrl = (id, start = 0) => `${HOME}/embed/${id}?${new URLSearchParams({
  autoplay: 1, rel: 0, playsinline: 1, enablejsapi: 1, origin: location.origin, ...(start ? { start } : {}),
})}`;

export function connect(frame, { onTime, onEnd }) {
  const send = (message) => frame.contentWindow?.postMessage(JSON.stringify({ id: 1, channel: 'widget', ...message }), HOME);
  const command = (func, ...args) => send({ event: 'command', func, args });
  let heard = false;
  let time = 0;
  let length = 0;
  let ended = false;

  const hello = setInterval(() => {
    if (heard || !frame.isConnected) clearInterval(hello);
    else send({ event: 'listening' });
  }, 300);

  const listen = (event) => {
    if (!frame.isConnected) {
      removeEventListener('message', listen);
      return;
    }
    if (event.source !== frame.contentWindow || event.origin !== HOME) return;
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    heard = true;
    const info = data?.event === 'onStateChange' ? { playerState: data.info } : data?.info;
    if (!info || typeof info !== 'object') return;
    if (Number.isFinite(info.duration) && info.duration > 0) length = info.duration;
    if (Number.isFinite(info.currentTime)) time = info.currentTime;
    const { playerState: state } = info;
    if (state === 0) {
      if (!ended) {
        ended = true;
        onTime(length, length, true);
        onEnd();
      }
      return;
    }
    if (state === 1) ended = false;
    if (!ended && length) onTime(time, length, state === 2);
  };
  // The frame has to be on the page before it can be heard, which happens a moment later.
  requestAnimationFrame(function wait() {
    if (frame.isConnected) addEventListener('message', listen);
    else if (!heard) setTimeout(wait, 100);
  });

  return {
    seek(seconds) {
      ended = false;
      command('seekTo', seconds, true);
      command('playVideo');
    },
  };
}
