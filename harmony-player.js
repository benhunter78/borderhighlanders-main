/*
 * Harmony player: plays up to three recordings of one tune together, with an
 * on/off button per part and the same 0.5x to 2x speed control as the tunes page.
 *
 * Usage:
 *   <div class="harmony-player" data-title="Mingulay Boat Song" data-bpm="80">
 *       <a href="tunes/Mingulay1.mp3" data-delay="0.0713">Melody</a>
 *       <a href="tunes/Mingulay2.mp3">Harmony 1</a>
 *       <a href="tunes/Mingulay3.mp3">Harmony 2</a>
 *   </div>
 *   <script src="harmony-player.js"></script>
 *
 * data-delay (seconds, optional) holds a part back when its recording starts
 * earlier than the others. Recordings exported from the same start point need none.
 *
 * data-length (seconds, optional, on the div) ends the tune there, for when one
 * recording runs on after the music has finished.
 *
 * All parts run off one clock and are always playing; the buttons only change
 * their volume. That is why a part switched on midway is already in the right place.
 */
(function() {
    // Slider positions match the players in tunes.html
    const RATES = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95,
                   1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2];
    const NORMAL = RATES.indexOf(1);
    const ICONS = '<svg class="hp-icon-play" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9.5-5.5z"/></svg>' +
                  '<svg class="hp-icon-pause" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.5h3.2v11H3.5zM9.3 2.5h3.2v11H9.3z"/></svg>';

    const CSS = `
        .harmony-player { --part-1: var(--primary-color, #557a60); --part-2: #1f5f8b; --part-3: #9a4a12; }
        body.vandalized .harmony-player { --part-1: #8a6600; }
        .hp-head { display: flex; align-items: center; gap: 0.75rem; }
        .hp-toggle {
            flex: 0 0 auto; width: 2.75rem; height: 2.75rem; border: none; border-radius: 50%;
            background-color: var(--primary-color, #557a60); color: white;
            display: grid; place-items: center; cursor: pointer;
        }
        .hp-toggle:hover { filter: brightness(0.88); }
        .hp-toggle svg { width: 16px; height: 16px; fill: currentColor; }
        .hp-icon-pause, .is-playing .hp-icon-play { display: none; }
        .is-playing .hp-icon-pause { display: block; }
        .is-error .hp-toggle { background-color: #bbb; cursor: not-allowed; }
        .hp-title { flex: 1 1 auto; min-width: 0; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 0.75rem; }
        .hp-name { font-weight: 600; }
        .hp-time { font-size: 0.8rem; color: #666; font-variant-numeric: tabular-nums; white-space: nowrap; }
        .hp-parts { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.6rem 0; }
        .hp-part {
            flex: 1 1 7rem; min-height: 2.75rem; padding: 0.4rem 0.75rem; font: inherit; font-size: 0.9rem; font-weight: 600;
            border: 2px solid var(--part); border-radius: 6px; background: white; color: var(--part); cursor: pointer;
        }
        .hp-part[aria-pressed="true"] { background: var(--part); color: white; }
        .hp-part::before { content: "Off"; display: inline-block; min-width: 2.2em; font-size: 0.75rem; font-weight: 400; }
        .hp-part[aria-pressed="true"]::before { content: "On"; }
        .hp-part:nth-child(1) { --part: var(--part-1); }
        .hp-part:nth-child(2) { --part: var(--part-2); }
        .hp-part:nth-child(3) { --part: var(--part-3); }
        .hp-toggle:focus-visible, .hp-part:focus-visible { outline: 3px solid var(--accent-color, #F1B300); outline-offset: 2px; }
        .hp-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem 1.25rem; }
        .harmony-player input[type="range"] { accent-color: var(--primary-color, #557a60); cursor: pointer; margin: 0; height: 1.5rem; min-width: 0; }
        .hp-seek { flex: 1 1 160px; }
        .hp-speed { flex: 1 1 240px; display: flex; align-items: center; gap: 0.5rem; font-size: 0.8rem; color: #666; }
        .hp-speed input { flex: 1 1 80px; }
        .hp-rate { min-width: 7em; font-variant-numeric: tabular-nums; font-weight: 600; color: #555; white-space: nowrap; }
        .is-adjusted .hp-rate { color: var(--primary-color, #557a60); }
        /* Phones: stack everything so the player fits a narrow table cell */
        @media (max-width: 600px) {
            .hp-head { gap: 0.6rem; }
            .hp-title { flex-direction: column; align-items: flex-start; }
            .hp-part { flex: 1 1 100%; padding: 0.4rem; }
            .hp-controls { flex-direction: column; align-items: stretch; }
            .hp-seek, .hp-speed { flex: none; }
            .hp-speed { display: block; }
            .hp-speed > span { display: none; }
            .harmony-player input[type="range"] { display: block; width: 50px; min-width: 100%; }
            .hp-rate { display: block; min-width: 0; white-space: normal; }
        }
    `;

    // ---- Audio engine. Runs in the browser's audio thread. ----
    // Changes speed without changing pitch by overlapping short slices of the
    // recording. Every part takes its slices from the same shared position, and may
    // only shift a slice by up to 6 ms to make a clean join, so parts can't drift apart.
    function engine() {
        class HarmonyEngine extends AudioWorkletProcessor {
            constructor() {
                super();
                this.hop = Math.round(sampleRate * 0.02);
                this.reach = Math.round(sampleRate * 0.006);
                this.fadeIn = new Float32Array(this.hop);
                for (let i = 0; i < this.hop; i++) {
                    this.fadeIn[i] = 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / this.hop);
                }
                this.parts = [];
                this.length = 0;
                this.pos = 0;           // shared position in the tune, in samples
                this.rate = 1;
                this.playing = false;
                this.level = 0;         // overall fade for play and pause
                this.ramp = 1 / (sampleRate * 0.015);
                this.used = this.hop;   // samples used from the current slice
                this.sinceReport = 0;
                this.port.onmessage = (e) => this.receive(e.data);
            }

            receive(m) {
                if (m.type === 'load') {
                    this.parts = m.parts.map((p) => ({
                        data: p.data,
                        delay: Math.round(p.delay * sampleRate),
                        target: p.on ? 1 : 0,
                        gain: p.on ? 1 : 0,
                        next: null,     // where the previous slice would carry on
                        out: new Float32Array(this.hop)
                    }));
                    this.length = m.length * sampleRate;
                } else if (m.type === 'play') {
                    this.playing = true;
                } else if (m.type === 'pause') {
                    this.playing = false;
                } else if (m.type === 'seek') {
                    this.pos = Math.max(0, Math.min(this.length, m.seconds * sampleRate));
                    this.jumped = true;
                } else if (m.type === 'rate') {
                    this.rate = m.rate;
                } else if (m.type === 'part') {
                    this.parts[m.index].target = m.on ? 1 : 0;
                }
            }

            // How well a slice starting at b carries on from a
            match(d, a, b, step) {
                let ab = 0, bb = 1e-6;
                for (let i = 0; i < this.hop; i += step) {
                    const y = d[b + i] || 0;
                    ab += (d[a + i] || 0) * y;
                    bb += y * y;
                }
                return ab / Math.sqrt(bb);
            }

            bestStart(d, from, want) {
                if (from === want) return want;
                let best = want, score = -Infinity;
                for (let s = want - this.reach; s <= want + this.reach; s += 4) {
                    const v = this.match(d, from, s, 4);
                    if (v > score) { score = v; best = s; }
                }
                const mid = best;
                score = -Infinity;
                for (let s = Math.max(want - this.reach, mid - 3); s <= Math.min(want + this.reach, mid + 3); s++) {
                    const v = this.match(d, from, s, 1);
                    if (v > score) { score = v; best = s; }
                }
                return best;
            }

            nextSlice() {
                const shared = Math.round(this.pos);
                for (const p of this.parts) {
                    const want = shared - p.delay;
                    let start = want;
                    if (p.next !== null && !this.jumped) {
                        // At normal speed keep going unbroken; otherwise find the cleanest join
                        start = this.rate === 1 && Math.abs(p.next - want) <= this.reach
                            ? p.next : this.bestStart(p.data, p.next, want);
                    }
                    for (let i = 0; i < this.hop; i++) {
                        const now = p.data[start + i] || 0;
                        const before = p.next === null ? 0 : p.data[p.next + i] || 0;
                        p.out[i] = before + (now - before) * this.fadeIn[i];
                    }
                    p.next = start + this.hop;
                }
                this.jumped = false;
                this.pos += this.hop * this.rate;
                this.used = 0;
            }

            process(inputs, outputs) {
                const out = outputs[0][0];
                if (!this.parts.length || (!this.playing && this.level === 0)) return true;

                for (let n = 0; n < out.length; n++) {
                    if (this.used >= this.hop) {
                        if (this.pos >= this.length) {
                            this.playing = false;
                            this.level = 0;
                            this.pos = 0;
                            this.jumped = true;
                            this.port.postMessage({ type: 'ended' });
                            return true;
                        }
                        this.nextSlice();
                    }
                    this.level = this.playing ? Math.min(1, this.level + this.ramp) : Math.max(0, this.level - this.ramp);
                    let sum = 0;
                    for (const p of this.parts) {
                        if (p.gain < p.target) p.gain = Math.min(p.target, p.gain + this.ramp);
                        else if (p.gain > p.target) p.gain = Math.max(p.target, p.gain - this.ramp);
                        sum += p.out[this.used] * p.gain;
                    }
                    this.used++;
                    // Leave headroom for three parts, and round off anything still too loud
                    let v = sum * 0.7 * this.level;
                    const a = Math.abs(v);
                    if (a > 0.7) v = Math.sign(v) * (0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3));
                    out[n] = v;
                }

                this.sinceReport += out.length;
                if (this.sinceReport > sampleRate / 20) {
                    this.sinceReport = 0;
                    this.port.postMessage({ type: 'position', seconds: this.pos / sampleRate });
                }
                return true;
            }
        }
        registerProcessor('harmony-engine', HarmonyEngine);
    }

    // ---- Shared audio setup, created on the first press of play ----
    let context = null;
    let engineReady = null;
    let active = null;
    let sleepTimer = null;

    function wakeAudio() {
        clearTimeout(sleepTimer);
        if (!context) {
            // Lets iPhones play with the ring/silent switch on silent, like the other players
            if (navigator.audioSession) navigator.audioSession.type = 'playback';
            context = new (window.AudioContext || window.webkitAudioContext)();
        }
        context.resume();
        if (!engineReady) {
            // A data: address (not blob:) so this also works when a page is opened straight from a folder
            const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent('(' + engine + ')()');
            engineReady = context.audioWorklet.addModule(url);
        }
        return engineReady;
    }

    function sleepAudio() {
        clearTimeout(sleepTimer);
        sleepTimer = setTimeout(function() { context.suspend(); }, 500);
    }

    async function loadPart(href) {
        const response = await fetch(href);
        if (!response.ok) throw new Error(href + ' returned ' + response.status);
        const audio = await context.decodeAudioData(await response.arrayBuffer());
        const mono = new Float32Array(audio.length);
        for (let c = 0; c < audio.numberOfChannels; c++) {
            const channel = audio.getChannelData(c);
            for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / audio.numberOfChannels;
        }
        return mono;
    }

    function formatTime(t) {
        return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
    }

    function buildPlayer(root) {
        const title = root.dataset.title;
        const bpm = parseInt(root.dataset.bpm, 10) || null;
        const parts = Array.from(root.querySelectorAll('a')).map(function(a) {
            return { name: a.textContent.trim(), href: a.href, delay: parseFloat(a.dataset.delay) || 0, on: true };
        });

        root.innerHTML =
            '<div class="hp-head">' +
                '<button type="button" class="hp-toggle">' + ICONS + '</button>' +
                '<div class="hp-title"><span class="hp-name"></span><span class="hp-time"></span></div>' +
            '</div>' +
            '<div class="hp-parts" role="group"></div>' +
            '<div class="hp-controls">' +
                '<input type="range" class="hp-seek" min="0" max="1000" step="1" value="0" disabled>' +
                '<label class="hp-speed"><span>Speed</span>' +
                    '<input type="range" min="0" max="' + (RATES.length - 1) + '" step="1" value="' + NORMAL + '">' +
                    '<output class="hp-rate"></output>' +
                '</label>' +
            '</div>';

        const toggle = root.querySelector('.hp-toggle');
        const timeEl = root.querySelector('.hp-time');
        const partsEl = root.querySelector('.hp-parts');
        const seek = root.querySelector('.hp-seek');
        const speed = root.querySelector('.hp-speed input');
        const rateEl = root.querySelector('.hp-rate');
        let node = null;
        let loading = null;
        let duration = 0;
        let playing = false;
        let dragging = false;

        root.querySelector('.hp-name').textContent = title;
        partsEl.setAttribute('aria-label', 'Parts of ' + title);
        seek.setAttribute('aria-label', 'Position in ' + title);
        speed.setAttribute('aria-label', 'Playback speed for ' + title);
        speed.title = 'Drag to change speed (0.5× to 2×). Double-click to reset to 1×.';

        function send(message) {
            if (node) node.port.postMessage(message);
        }

        function showTime(seconds) {
            timeEl.textContent = formatTime(seconds) + ' / ' + formatTime(duration);
        }

        function setPlaying(on) {
            playing = on;
            root.classList.toggle('is-playing', on);
            toggle.setAttribute('aria-label', (on ? 'Pause ' : 'Play ') + title);
        }

        function applyRate() {
            const rate = RATES[parseInt(speed.value, 10)];
            const tempo = bpm ? Math.round(bpm * rate) + ' bpm' : '';
            send({ type: 'rate', rate: rate });
            rateEl.textContent = rate + '×' + (tempo ? ' · ' + tempo : '');
            speed.setAttribute('aria-valuetext', rate + '×' + (tempo ? ', ' + tempo : ''));
            root.classList.toggle('is-adjusted', rate !== 1);
        }

        async function load(ready) {
            timeEl.textContent = 'loading…';
            const data = await Promise.all(parts.map(function(p) { return loadPart(p.href); }).concat(ready));
            duration = Math.max(...parts.map(function(p, i) { return data[i].length / context.sampleRate + p.delay; }));
            duration = Math.min(duration, parseFloat(root.dataset.length) || duration);
            node = new AudioWorkletNode(context, 'harmony-engine', { numberOfInputs: 0, outputChannelCount: [1] });
            node.connect(context.destination);
            node.port.onmessage = function(e) {
                if (e.data.type === 'ended') {
                    setPlaying(false);
                    seek.value = 1000;
                    showTime(duration);
                    if (active === player) sleepAudio();
                } else if (!dragging && playing) {
                    const t = Math.min(e.data.seconds, duration);
                    seek.value = Math.round(t / duration * 1000);
                    showTime(t);
                }
            };
            node.port.postMessage({
                type: 'load',
                length: duration,
                parts: parts.map(function(p, i) { return { data: data[i], delay: p.delay, on: p.on }; })
            }, parts.map(function(p, i) { return data[i].buffer; }));
            seek.disabled = false;
            showTime(0);
            applyRate();
        }

        const player = {
            pause: function() {
                setPlaying(false);
                send({ type: 'pause' });
                sleepAudio();
            }
        };

        async function play() {
            if (active && active !== player) active.pause();
            active = player;
            setPlaying(true);
            root.dispatchEvent(new CustomEvent('harmonyplay', { bubbles: true, detail: player }));
            const ready = wakeAudio();
            try {
                if (!loading) loading = load(ready);
                await loading;
                if (playing) send({ type: 'play' });
            } catch (err) {
                console.error(err);
                setPlaying(false);
                root.classList.add('is-error');
                timeEl.textContent = 'unavailable';
            }
        }

        toggle.addEventListener('click', function() {
            if (root.classList.contains('is-error')) return;
            if (playing) {
                player.pause();
            } else {
                play();
            }
        });

        parts.forEach(function(part, index) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'hp-part';
            button.textContent = part.name;
            button.setAttribute('aria-pressed', 'true');
            button.addEventListener('click', function() {
                part.on = !part.on;
                button.setAttribute('aria-pressed', String(part.on));
                send({ type: 'part', index: index, on: part.on });
            });
            partsEl.appendChild(button);
        });

        seek.addEventListener('input', function() {
            dragging = true;
            const t = seek.value / 1000 * duration;
            send({ type: 'seek', seconds: t });
            showTime(t);
        });
        seek.addEventListener('change', function() { dragging = false; });

        speed.addEventListener('input', applyRate);
        speed.addEventListener('dblclick', function() {
            speed.value = NORMAL;
            applyRate();
        });

        setPlaying(false);
        applyRate();
    }

    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    document.querySelectorAll('.harmony-player').forEach(buildPlayer);
})();
