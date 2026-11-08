# Contributing

This repository holds the `did:bsv` method specification, the mainnet vectors that pin it, and the reference resolver. Changes to any of them are made by pull request against `main`. The tests are the gate: a pull request that does not pass `npm test` is not reviewed.

## What kind of change you are making

**A change to how an existing transaction is read** is a new major version of the specification. It means a chain that resolved one way yesterday resolves another way today. Such a change needs a written case in the pull request, a vector that shows the difference, and agreement from the maintainers before the text changes. Expect it to be rare.

**A clarification** says more precisely what the method already does. It changes no vector's expected result. These are welcome and are usually merged quickly.

**A resolver change** is any change under `src/`. It must keep every vector's expected result unchanged unless it accompanies a specification change of the first kind, and it must come with a test.

**A new vector** is a real mainnet chain added under `vectors/`. Fetch it with `scripts/fetch-vectors.ts`, write its `expected` block by hand after checking the chain facts against a block explorer, add its name to the list in `tests/vectors.test.ts`, and describe it in `vectors/README.md`. A vector that exercises something no existing vector covers, such as a funding transaction, is especially wanted.

## Writing

The specification uses RFC 2119 key words only in capitals and only where it means them. Every transaction it cites must exist in the vectors; the tests enforce this. Prose is in Australian English. No em dashes anywhere in the repository; the tests enforce this too.

## Running the checks

```sh
npm ci
npm run build
npm test
```

The tests run offline against the vectors and take a few seconds. Continuous integration runs the same commands plus a Docker build on every pull request.

## Releases

The hosted resolver is released from `main`; see `docs/hosted-resolver.md`. A specification version is declared in the header of `spec/did-bsv.md` and recorded in `CHANGELOG.md`. The package version in `package.json` tracks the resolver and is tagged on release.
