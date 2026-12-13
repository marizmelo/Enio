<!-- For a pull request that adds or changes a file under examples/lessons/.
     Open it with ?template=lesson.md on the compare page.
     The format is in examples/lessons/README.md; the loop is in docs/contributing-lessons.md. -->

## The lesson

- File: `examples/lessons/<area>/<id>.json`
- The kind of request it is for, in a sentence:

## The model it was checked on

- Model, and how it was served (Enio's own server, llama.cpp, Ollama, LM Studio, …):
- The file's `reported` holds this model and verdict: yes / no

## What the bench printed

Paste the block under "to paste into a pull request" from
`ENIO_BENCH_SERVER_OK=1 node scripts/lesson-bench.mjs <id>`, and under it
the calls of every run. The calls are what is reviewed, not the count.

```
```

## Before asking for review

- [ ] `npm test` passes with the file in place.
- [ ] The task, its variations and every result are made up: no real name, folder, address, account or link. Links use `example.com` or a `.example` host.
- [ ] The results come from the fixtures the file names, or from a fixture added in this pull request.
- [ ] The first variation is the task with another value; no variation is the task again.
- [ ] `measured` is empty. The maintainer's run fills it in.
- [ ] If the lesson runs a command, it was run once on a real machine and did what the task says.
