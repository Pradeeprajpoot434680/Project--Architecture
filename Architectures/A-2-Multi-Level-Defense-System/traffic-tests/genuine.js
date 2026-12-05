const base = new URL(process.env.BASE_URL || 'http://localhost:18080');

function main(){
    // choose a random number of requests between 40 and 100 for each batch
    const count = Math.floor(Math.random() * (40 + 1)) + 40;

    for(let i = 0; i < count; i++){
        const clientIp = `192.0.2.${Math.floor(Math.random() * 254) + 1}`;
        const path = '/api/products';
        const startedAt = performance.now();

        fetch(new URL(path, base), {
            headers: { accept: 'application/json', 'x-forwarded-for': clientIp },
            signal: AbortSignal.timeout(10000)
        })
        .then(response => {
            const latencyMs = performance.now() - startedAt;
            console.log(`Request ${i + 1}/${count} from ${clientIp} completed with status ${response.status} in ${latencyMs.toFixed(2)} ms`);
        })
        .catch(error => {
            const latencyMs = performance.now() - startedAt;
            console.error(`Request ${i + 1}/${count} from ${clientIp} failed after ${latencyMs.toFixed(2)} ms: ${error.message}`);
        });
    }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });