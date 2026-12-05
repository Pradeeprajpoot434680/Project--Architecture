const history = [];

const $ = id => document.getElementById(id);

function fmt(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;

    return `${h}h ${m}m ${s}s`;
}

function draw() {
    const max = Math.max(1, ...history);

    const points = history.map((v, i) =>
        `${(i / Math.max(1, history.length - 1)) * 720},${180 - (v / max) * 165}`
    );

    $('line').setAttribute('points', points.join(' '));

    $('area').setAttribute(
        'd',
        points.length
            ? `M ${points[0]} L ${points.join(' L ')} L 720,190 Z`
            : ''
    );
}

async function refresh() {
    try {
        const r = await fetch('/api/metrics', {
            headers: {
                accept: 'application/json'
            }
        });

        if (!r.ok) {
            throw Error('metrics endpoint unavailable');
        }

        const d = await r.json();

        $('connection').textContent = 'Connected';
        $('dot').parentElement.classList.add('ok');

        $('rps').textContent = d.requestsPerSecond.toFixed(2);
        $('total').textContent = d.totalRequests.toLocaleString();
        $('p95').textContent = d.latencyMs.p95;

        $('cpu').textContent = `${d.process.cpuPercent}%`;
        $('cpuBar').style.width =
            `${Math.min(100, d.process.cpuPercent)}%`;

        $('memory').textContent = `${d.process.memoryMb} MB`;
        $('memBar').style.width =
            `${Math.min(100, d.process.memoryMb / 512 * 100)}%`;

        $('heap').textContent = `${d.process.heapUsedMb} MB`;

        $('load').textContent =
            `${d.system.load1.toFixed(2)} / ${d.system.cores} cores`;

        $('uptime').textContent = fmt(d.uptimeSeconds);

        $('updated').textContent =
            `Updated ${new Date(d.at).toLocaleTimeString()}`;

        history.push(d.requestsPerSecond);

        if (history.length > 48) {
            history.shift();
        }

        draw();

        $('statuses').innerHTML =
            Object.entries(d.statuses)
                .sort((a, b) => a[0] - b[0])
                .map(([s, n]) =>
                    `<span class="status">HTTP ${s}<b>${n.toLocaleString()}</b></span>`
                )
                .join('') ||
            '<span class="status">No requests observed yet</span>';

    } catch (e) {
        $('connection').textContent = 'Disconnected';
        $('dot').parentElement.classList.remove('ok');
    }
}

refresh();

setInterval(refresh, 1000);
