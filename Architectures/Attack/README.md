# Local load probe

This folder contains the development-only route load script. It is separate from the backend source and is excluded from the backend container image.

From `myApplication/`, configure `.env` with `TRUST_PROXY=1` for local forwarded-IP simulation, start the services with `docker compose up --build`, then run:

```sh
npm run load:local
```

The script is bounded to 100 requests per route batch and concurrency of 5. It uses RFC 5737 documentation IP addresses in `X-Forwarded-For` and is intended for the local lab only.
