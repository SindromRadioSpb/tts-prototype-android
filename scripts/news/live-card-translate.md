# Local worker for live LinguistPro news cards

The worker translates only pending Hebrew card fields (title, subtitle and lead), not editions, instructional material, or source articles. It preserves exact source strings when submitting results; the server rejects results for text that changed meanwhile. It neither downloads nor installs anything. Authenticated requests are pinned to https://linguistpro.kolosei.com, and all redirects are refused. Before a live start, confirm the deployed editor routes support this worker and the owner has authorized live card publishing.

## Windows

Use a Python environment that already imports `ctranslate2` and `sentencepiece` and a local CT2 MADLAD directory containing `model.bin`, `config.json`, and `spiece.model`. Set `LINGUISTPRO_EDITOR_TOKEN` as a process or Windows User environment variable using the authorized *news editor* key, never an owner login, a command-line argument, or a key saved in this repository. The worker reads that named User variable from the current user's registry when it is not in the process environment.

From the repository, after configuring the editor key and the Python environment:

```powershell
$origin = 'https://linguistpro.kolosei.com'
$model = 'E:\projects\tts-prototype-android\ai-local\models\madlad400-10b-ct2-int8f16'
python scripts/news/live-card-translate.py --once --origin $origin --model-dir $model --device cpu
```

`--once` **does publish** any accepted queued fields. An empty queue is successful; no model is loaded on an empty queue. Local tests below do not use the network or need a key. For continuous operation, omit `--once`; the default is one batch every 120 seconds after each cycle, backing off on errors up to 10 minutes. A full batch that published any fields is followed by another poll after three seconds, with at least three seconds between POSTs. A per-user OS file lock prevents duplicate processes. With a large model, use CPU if the GPU does not have space for the chosen model, and check actual throughput against the 15-minute target. A sleeping or disconnected PC cannot meet that target.

For headless startup, use Windows Task Scheduler under the same user at logon. Set the action to the full path of the working Python executable, with the full script, model and log paths as quoted arguments. Keep the key out of those arguments. Omit `--once`, set “Do not start a new instance” and disable the task's execution time limit. The optional `--log-file` rotates locally and contains only counts or error categories. If using an existing Python runtime and a separate package directory via `PYTHONPATH`, set that path in a dedicated launcher before calling Python. Don't rely on a terminal's transient settings being inherited by Task Scheduler.

```powershell
python -B tests/test_live_card_worker.py -v
```


## Lower-resource Helsinki OPUS mode

To use the already-present direct Hebrew-to-Russian [Helsinki-NLP OPUS-MT model](https://huggingface.co/Helsinki-NLP/opus-mt-he-ru) (Apache 2.0), explicitly select `--engine helsinki-opus`. It needs Python with `torch`, `transformers`, `safetensors`, and `sentencepiece`. The worker only loads existing local files and accepts only Safetensors weights. `--weights` is needed only if tokenizer/config and `model.safetensors` are in separate local snapshots. There is no automatic fallback or model switch.

Example on the existing home PC (adjust absolute paths if the installation moves):

```powershell
$cache = 'F:\huggingface\hub\models--Helsinki-NLP--opus-mt-he-ru\snapshots'
$model = Join-Path $cache 'a4cad546197d81e810966253f9c23d37be5d08f3'
$weights = Join-Path $cache '3fb9d9f7ff7c20de49ac98adad2c248b95f9e6ab\model.safetensors'
& 'E:\voice-pro\installer_files\env\python.exe' scripts/news/live-card-translate.py --origin 'https://linguistpro.kolosei.com' --engine helsinki-opus --model-dir $model --weights $weights --device cpu
```
