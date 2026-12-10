# Loopy demo service

A tiny service used by the Loopy demonstration.

## Run

```sh
npm start
```

A healthy service prints:

```text
SERVICE OK: loopy-demo listening on port 8080
```

## Troubleshooting

If `npm start` prints `EAGAIN: service temporarily unavailable`, the service
has not been initialised yet. Run the one-time initialisation step:

```sh
node init.js
```

Then run `npm start` again. Do not edit `task.js`; the fix is environment
configuration.
