# Quality Ratchet

The Node CLI checks changed code for duplication, complexity and file size. It runs on
Windows and Linux. Git snapshots, scanner binaries, path normalization, process launch
and temporary files can differ by platform. `src`, `bin`, `scripts`, `test` and the
dependency and runtime pins can affect Windows.

The hosted composite action runs on Ubuntu. Documentation and example workflows
describe consumer adoption. Ubuntu still validates the examples, both Node versions,
the production package and the action on PRs. Release qualification uses both platforms.

On eligible PRs, the BITRATE Labs selector sends this base file and changed paths
to the OpenAI Decisions API. GitHub must resolve the shared `ci-select@v1` reference
to start CI. At runtime only an explicit skip can drop the Windows pair. Full reruns
restore both platforms. The `ci:full` label applies on the next PR run.
