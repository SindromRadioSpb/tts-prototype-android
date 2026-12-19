# Keys by task in LinguistPro

Open [Studio](/#classicKeysCard) and expand **Keys by task** between speech and translation settings. Configure just the tasks you want.

| What I want to do | Studio row | Where to get the key |
|---|---|---|
| Turn a recording or video into a study text | Transcribe a file · Gemini Transcribe | Google AI Studio |
| Speak into the microphone and see my answer | Transcribe my voice · Gemini Live | Google AI Studio |
| Hear a written sentence | Read text aloud · Google Cloud TTS | Google Cloud, Text-to-Speech API |
| Translate a lesson or get word glosses with Gemini | Translate and explain text · Gemini | Google AI Studio |
| Translate a table with GCP Translate | Translate text · Google Cloud Translation | Google Cloud, Cloud Translation API |

For example, if you translate lessons with ChatGPT and use Gemini for files and speaking practice, set the file and voice rows. You can enter the same compatible key twice or give each task its own. Changing an explicitly saved file key leaves the voice key intact.

If you leave a file or voice key unset, its row shows whether the Gemini translation key is used by default. Changing the translation key affects tasks using that default. If an explicitly configured key fails, LinguistPro does not silently switch to another project.

Recording yourself locally, playing videos, reading, flashcards and using a connected assistant need no Google key. Browser voices depend on device support. The [Companion](/docs/LOCAL_ASR_COMPANION_GUIDE.en.md) supports local transcription.

## Set up Gemini

1. Check the project and tier in [Google AI Studio](https://aistudio.google.com/projects). For a free allowance, choose an eligible Free Tier project.
2. Open [API keys](https://aistudio.google.com/apikey). Select a key or choose **Create API key** for your project. Copy the full key.
3. In [Studio](/#classicKeysCard) open the relevant task, paste the key and save it. For voice, select **Check and save**. A rejected replacement leaves the existing voice key in place.
4. **Check without recording** opens a connection without using the microphone or sending audio. For a spoken attempt, open the [Speaking Room](/speaking.html), choose **Transcribe with Gemini Live → Record via Google**, and wait for Stop to appear.

The Speaking Room and Studio share the voice setting. The file setting is also available while adding media from your device. The model list check for files does not establish that Live is available. Live sends your voice to Google. Review the [terms for your tier](https://aistudio.google.com/docs/pricing).

## Set up Google Cloud

1. Select a project and check billing in [Google Cloud Console](https://console.cloud.google.com/).
2. Under **APIs & Services → Library**, enable **Cloud Text-to-Speech API** for reading aloud or **Cloud Translation API** for translation.
3. In [Credentials](https://console.cloud.google.com/apis/credentials) choose **Create credentials → API key**. Restrict each key to its intended API.
4. Paste the key into the matching Studio row and save. Select Google online voices or GCP Translate as appropriate. Testing a Google voice can consume speech quota.

## If a task fails

- If it works on your phone but not your PC, compare the task and the last characters of its key. Each device and browser stores settings separately.
- If prepaid credit is depleted, check [billing](https://aistudio.google.com/docs/billing) or select an eligible key from another project. Keys in one project share its balance and [rate limits](https://aistudio.google.com/rate-limit).
- If recording does not start, check the connection without recording, then check the microphone permission and your selected input device.

Keep keys out of chats, screenshots and public files. Removing a key from your browser does not revoke it at Google. Replace exposed keys at the provider and update affected tasks. See [Google Cloud key management](https://docs.cloud.google.com/docs/authentication/api-keys), [privacy](/docs/PRIVACY.md) and [browser storage](/docs/OPFS_USER_GUIDE.md).
