# File Description: Read word timings from a cached faster-whisper model without downloads.
# Inputs and outputs: Local WAV path -> JSON array of timed words on stdout.
# Used by: Voice Booth autoTrim when Whisper is explicitly requested.
import json
import sys

from faster_whisper import WhisperModel


# Use only the local model cache and keep recognition independent of prior takes.
def main() -> None:
    model = WhisperModel("small.en", device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = model.transcribe(sys.argv[1], word_timestamps=True, condition_on_previous_text=False)
    words = []
    for segment in segments:
        for word in segment.words or []:
            if word.end > word.start and word.word.strip():
                words.append(
                    {"word": word.word.strip(), "start": word.start, "end": word.end, "confidence": word.probability}
                )
    print(json.dumps(words))


if __name__ == "__main__":
    main()
