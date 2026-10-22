const names = ['c1', 'c2', 'c3', 'c4'];

const root = document.querySelector('#containers');

const fmt = value =>
    Number.isFinite(value) ? value.toFixed(1) : '—';

const bytes = value =>
    Number.isFinite(value)
        ? `${(value / 1048576).toFixed(0)} MiB`
        : '—';

const POLL_INTERVAL_MS = 500;
const REQUEST_TIMEOUT_MS = 2000;

// ==================================================
// CREATE CONTAINER CARDS
// ==================================================

function card(name) {
    return `
        <article class="card" id="${name}">
            <div class="cardhead">
                <div>
                    <span class="instance">${name}</span>
                    <span class="health">
                        <i></i>
                        <b>Loading</b>
                    </span>
                </div>
                <span class="served">Starting</span>
            </div>

            <div class="meter">
                <div>
                    <span>Container CPU</span>
                    <b data-cpu>—</b>
                </div>
                <div class="track">
                    <i data-cpubar></i>
                </div>
            </div>

            <div class="meter">
                <div>
                    <span>Container memory</span>
                    <b data-memory>—</b>
                </div>
                <div class="track">
                    <i data-membar></i>
                </div>
                <small data-memdetail>Limit unavailable</small>
            </div>

            <div class="latencies">
                <div>
                    <span>Requests / sec</span>
                    <b data-rps>—</b>
                </div>

                <div>
                    <span>Response p95</span>
                    <b><em data-p95>—</em> ms</b>
                </div>

                <div class="max">
                    <span>Highest recent response</span>
                    <b><em data-max>—</em> ms</b>
                </div>
            </div>

            <div class="footline">
                <span>Total requests</span>
                <b data-total>—</b>

                <span>Sample size</span>
                <b data-sample>—</b>
            </div>
        </article>
    `;
}

root.innerHTML = names.map(card).join('');

// ==================================================
// FETCH DATA WITH TIMEOUT
// ==================================================

async function get(path) {
    const response = await fetch(path, {
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${path}`);
    }

    return response.json();
}

// ==================================================
// UPDATE ONE CONTAINER
// ==================================================

async function refreshOne(name) {
    const el = document.getElementById(name);

    try {
        const [metrics, resources] = await Promise.all([
            get(`/telemetry/${name}/metrics`),
            get(`/telemetry/${name}/instance-stats`)
        ]);

        const cpu = resources.cpu?.usagePercent;
        const mem = resources.memory?.usagePercent;

        // Health status.
        const state = el.querySelector('.health');

        state.classList.add('up');
        state.querySelector('b').textContent = 'Healthy';

        el.querySelector('.served').textContent =
            `Instance ${resources.instance ?? name}`;

        // CPU.
        el.querySelector('[data-cpu]').textContent =
            Number.isFinite(cpu) ? `${fmt(cpu)}%` : '—';

        el.querySelector('[data-cpubar]').style.width =
            `${Math.max(0, Math.min(100, cpu ?? 0))}%`;

        // Memory.
        el.querySelector('[data-memory]').textContent =
            Number.isFinite(mem) ? `${fmt(mem)}%` : '—';

        el.querySelector('[data-membar]').style.width =
            `${Math.max(0, Math.min(100, mem ?? 0))}%`;

        el.querySelector('[data-memdetail]').textContent =
            `${bytes(resources.memory?.usageBytes)} used / ` +
            `${bytes(resources.memory?.limitBytes)} limit`;

        // Request rate and latency.
        el.querySelector('[data-rps]').textContent =
            fmt(metrics.requestsPerSecond);

        el.querySelector('[data-p95]').textContent =
            fmt(metrics.latencyMs?.p95);

        el.querySelector('[data-max]').textContent =
            fmt(metrics.latencyMs?.maxRecent);

        // Request counts.
        el.querySelector('[data-total]').textContent =
            Number(metrics.totalRequests ?? 0).toLocaleString();

        el.querySelector('[data-sample]').textContent =
            Number(metrics.latencyMs?.sampleSize ?? 0).toLocaleString();

        return {
            ok: true,
            requests: Number(metrics.totalRequests ?? 0)
        };

    } catch (error) {
        const state = el.querySelector('.health');

        state.classList.remove('up');
        state.querySelector('b').textContent = 'Unavailable';

        el.querySelector('.served').textContent =
            'Telemetry endpoint unavailable';

        // Clear stale measurements when the container cannot be reached.
        el.querySelector('[data-cpu]').textContent = '—';
        el.querySelector('[data-cpubar]').style.width = '0%';

        el.querySelector('[data-memory]').textContent = '—';
        el.querySelector('[data-membar]').style.width = '0%';

        el.querySelector('[data-memdetail]').textContent =
            'Metrics unavailable';

        el.querySelector('[data-rps]').textContent = '—';
        el.querySelector('[data-p95]').textContent = '—';
        el.querySelector('[data-max]').textContent = '—';

        el.querySelector('[data-total]').textContent = '—';
        el.querySelector('[data-sample]').textContent = '—';

        console.error(`Failed to refresh ${name}:`, error.message);

        return {
            ok: false,
            requests: 0
        };
    }
}

// ==================================================
// UPDATE DASHBOARD
// ==================================================

async function refresh() {
    const results = await Promise.all(
        names.map(refreshOne)
    );

    const ready = results.filter(result => result.ok).length;

    document.querySelector('#healthy').textContent =
        `${ready} / ${names.length}`;

    document.querySelector('#requests').textContent =
        results
            .reduce((sum, result) => sum + result.requests, 0)
            .toLocaleString();

    const state = document.querySelector('#state');

    state.textContent = ready === names.length
        ? 'All replicas reporting'
        : `${ready} of ${names.length} replicas reporting`;

    state.classList.toggle('ok', ready === names.length);

    document.querySelector('#updated').textContent =
        `Updated ${new Date().toLocaleTimeString()}`;
}

// ==================================================
// POLL EVERY 500 MS WITHOUT OVERLAPPING REFRESHES
// ==================================================

async function startPolling() {
    while (true) {
        const started = performance.now();

        try {
            await refresh();
        } catch (error) {
            console.error('Monitor refresh failed:', error);
        }

        const elapsed = performance.now() - started;

        const wait = Math.max(
            0,
            POLL_INTERVAL_MS - elapsed
        );

        await new Promise(resolve => setTimeout(resolve, wait));
    }
}

// Start exactly one polling loop.
startPolling();
