"""Single source of truth for GharLine's 11 verified major Sarvam languages."""

from __future__ import annotations

import copy
import re
from typing import Any

DEFAULT_LANGUAGE_CODE = "te-IN"
ALLOWED_TONE_PREFS: tuple[str, ...] = ("warm_respectful", "casual", "concise")

# Exact speaker literals verified against installed `sarvamai 0.1.52`
# (`sarvamai.types.text_to_speech_speaker.TextToSpeechSpeaker`).
_LANGUAGE_SPECS: tuple[dict[str, Any], ...] = (
    {
        "code": "te-IN",
        "name": "Telugu",
        "native_name": "తెలుగు",
        "script_name": "Telugu",
        "mix_label": "Tenglish",
        "tone_note": (
            "Use warm, respectful everyday spoken Telugu in Telugu script "
            "(for example మీరు, అమ్మా/నాన్న). Avoid stiff bookish Telugu."
        ),
        "default_speaker": "kavitha_te_conversation",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "kavitha_te_conversation",
                "label": "Kavitha (Conversation)",
                "style": "Warm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "kavitha_te_narration",
                "label": "Kavitha (Narration)",
                "style": "Clear, steady reading",
                "is_fallback": False,
            },
            {
                "id": "pooja_te_conversation",
                "label": "Pooja (Conversation)",
                "style": "Gentle, conversational",
                "is_fallback": False,
            },
            {
                "id": "tarun_te_narration",
                "label": "Tarun (Narration)",
                "style": "Calm, structured reading",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "hi-IN",
        "name": "Hindi",
        "native_name": "हिन्दी",
        "script_name": "Devanagari",
        "mix_label": "Hinglish",
        "tone_note": (
            "Use warm, respectful everyday spoken Hindi in Devanagari script "
            "(for example आप, माँ/पापा). Avoid overly formal Sanskritized Hindi."
        ),
        "default_speaker": "roopa_hi_conversational",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "roopa_hi_conversational",
                "label": "Roopa (Conversation)",
                "style": "Warm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "roopa_hi_companion",
                "label": "Roopa (Companion)",
                "style": "Gentle, reassuring",
                "is_fallback": False,
            },
            {
                "id": "roopa_hi_narration",
                "label": "Roopa (Narration)",
                "style": "Clear, steady reading",
                "is_fallback": False,
            },
            {
                "id": "ritu_hi_conversation",
                "label": "Ritu (Conversation)",
                "style": "Natural, friendly dialogue",
                "is_fallback": False,
            },
            {
                "id": "kavya_hi_conversational",
                "label": "Kavya (Conversation)",
                "style": "Soft, conversational",
                "is_fallback": False,
            },
            {
                "id": "tarun_hi_conversational",
                "label": "Tarun (Conversation)",
                "style": "Calm, everyday dialogue",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "ta-IN",
        "name": "Tamil",
        "native_name": "தமிழ்",
        "script_name": "Tamil",
        "mix_label": "Tanglish",
        "tone_note": (
            "Use warm, respectful everyday spoken Tamil in Tamil script "
            "(for example நீங்கள், அம்மா/அப்பா). Avoid stiff literary prose."
        ),
        "default_speaker": "gokul_ta_narration",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "gokul_ta_narration",
                "label": "Gokul (Narration)",
                "style": "Clear, calm reading",
                "is_fallback": False,
            },
            {
                "id": "vijay_ta_narration",
                "label": "Vijay (Narration)",
                "style": "Steady, warm reading",
                "is_fallback": False,
            },
            {
                "id": "aravind_ta_ads",
                "label": "Aravind (Expressive)",
                "style": "Crisp, clear delivery",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "kn-IN",
        "name": "Kannada",
        "native_name": "ಕನ್ನಡ",
        "script_name": "Kannada",
        "mix_label": "Kanglish",
        "tone_note": (
            "Use warm, respectful everyday spoken Kannada in Kannada script "
            "(for example ನೀವು, ಅಮ್ಮ/ಅಪ್ಪ). Avoid stiff literary prose."
        ),
        "default_speaker": "chaitra_kn_conversation",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "chaitra_kn_conversation",
                "label": "Chaitra (Conversation)",
                "style": "Warm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "chaitra_kn_narration",
                "label": "Chaitra (Narration)",
                "style": "Clear, steady reading",
                "is_fallback": False,
            },
            {
                "id": "chetan_kn_conversation",
                "label": "Chetan (Conversation)",
                "style": "Calm, conversational",
                "is_fallback": False,
            },
            {
                "id": "suchitra_kn_narration",
                "label": "Suchitra (Narration)",
                "style": "Gentle, clear reading",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "ml-IN",
        "name": "Malayalam",
        "native_name": "മലയാളം",
        "script_name": "Malayalam",
        "mix_label": "Manglish",
        "tone_note": (
            "Use warm, respectful everyday spoken Malayalam in Malayalam script "
            "(for example നിങ്ങൾ, അമ്മ/അച്ഛൻ). Avoid stiff formal prose."
        ),
        "default_speaker": "aparna_en_companion",
        "has_native_speakers": False,
        "speakers": (
            {
                "id": "aparna_en_companion",
                "label": "Aparna (Cross-lingual fallback)",
                "style": "Warm companion voice; no native Malayalam persona in SDK 0.1.52",
                "is_fallback": True,
            },
            {
                "id": "roopa_hi_conversational",
                "label": "Roopa (Cross-lingual fallback)",
                "style": "Conversational voice; no native Malayalam persona in SDK 0.1.52",
                "is_fallback": True,
            },
        ),
    },
    {
        "code": "bn-IN",
        "name": "Bengali",
        "native_name": "বাংলা",
        "script_name": "Bengali",
        "mix_label": "Banglish",
        "tone_note": (
            "Use warm, respectful everyday spoken Bengali in Bengali script "
            "(for example আপনি or তুমি as natural, মা/বাবা). Avoid stiff sadhu prose."
        ),
        "default_speaker": "roopa_bn_conversational",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "roopa_bn_conversational",
                "label": "Roopa (Conversation)",
                "style": "Warm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "arnab_bn_conversation",
                "label": "Arnab (Conversation)",
                "style": "Calm, natural dialogue",
                "is_fallback": False,
            },
            {
                "id": "bimal_bn_suspense",
                "label": "Bimal (Narration)",
                "style": "Deep, measured reading",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "mr-IN",
        "name": "Marathi",
        "native_name": "मराठी",
        "script_name": "Devanagari",
        "mix_label": "Marathi + English",
        "tone_note": (
            "Use warm, respectful everyday spoken Marathi in Devanagari script "
            "(for example तुम्ही, आई/बाबा). Avoid overly formal prose."
        ),
        "default_speaker": "ishita_mr_conversational",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "ishita_mr_conversational",
                "label": "Ishita (Conversation)",
                "style": "Warm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "nilesh_mr_conversation",
                "label": "Nilesh (Conversation)",
                "style": "Calm, natural dialogue",
                "is_fallback": False,
            },
            {
                "id": "mrunal_mr_narration",
                "label": "Mrunal (Narration)",
                "style": "Clear, steady reading",
                "is_fallback": False,
            },
            {
                "id": "neha_mr_narration",
                "label": "Neha (Narration)",
                "style": "Gentle, clear reading",
                "is_fallback": False,
            },
            {
                "id": "ritu_mr_narration",
                "label": "Ritu (Narration)",
                "style": "Balanced, steady reading",
                "is_fallback": False,
            },
            {
                "id": "soham_mr_narration",
                "label": "Soham (Narration)",
                "style": "Warm, measured reading",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "gu-IN",
        "name": "Gujarati",
        "native_name": "ગુજરાતી",
        "script_name": "Gujarati",
        "mix_label": "Gujlish",
        "tone_note": (
            "Use warm, respectful everyday spoken Gujarati in Gujarati script "
            "(for example તમે, મમ્મી/પપ્પા). Avoid overly formal prose."
        ),
        "default_speaker": "pooja_gu_conversational",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "pooja_gu_conversational",
                "label": "Pooja (Conversation)",
                "style": "Warm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "bhavik_gu_conversation",
                "label": "Bhavik (Conversation)",
                "style": "Calm, natural dialogue",
                "is_fallback": False,
            },
            {
                "id": "pooja_gu_customer",
                "label": "Pooja (Clear)",
                "style": "Polite, crisp delivery",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "pa-IN",
        "name": "Punjabi",
        "native_name": "ਪੰਜਾਬੀ",
        "script_name": "Gurmukhi",
        "mix_label": "Punglish",
        "tone_note": (
            "Use warm, respectful everyday spoken Punjabi in Gurmukhi script "
            "(for example ਤੁਸੀਂ, ਮੰਮੀ/ਪਾਪਾ). Avoid stiff formal prose."
        ),
        "default_speaker": "anand_pa_conversation",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "anand_pa_conversation",
                "label": "Anand (Conversation)",
                "style": "Warm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "harpreet_pa_narration",
                "label": "Harpreet (Narration)",
                "style": "Clear, steady reading",
                "is_fallback": False,
            },
            {
                "id": "anand_pa_customer",
                "label": "Anand (Clear)",
                "style": "Polite, steady delivery",
                "is_fallback": False,
            },
            {
                "id": "jaspal_pa_banking",
                "label": "Jaspal (Measured)",
                "style": "Crisp, steady reading",
                "is_fallback": False,
            },
        ),
    },
    {
        "code": "od-IN",
        "name": "Odia",
        "native_name": "ଓଡ଼ିଆ",
        "script_name": "Odia",
        "mix_label": "Odia + English",
        "tone_note": (
            "Use warm, respectful everyday spoken Odia in Odia script "
            "(for example ଆପଣ, ମା'/ବାପା). Avoid overly formal prose."
        ),
        "default_speaker": "roopa_hi_conversational",
        "has_native_speakers": False,
        "speakers": (
            {
                "id": "roopa_hi_conversational",
                "label": "Roopa (Cross-lingual fallback)",
                "style": "Conversational voice; no native Odia persona in SDK 0.1.52",
                "is_fallback": True,
            },
            {
                "id": "aparna_en_companion",
                "label": "Aparna (Cross-lingual fallback)",
                "style": "Warm companion voice; no native Odia persona in SDK 0.1.52",
                "is_fallback": True,
            },
        ),
    },
    {
        "code": "en-IN",
        "name": "English (India)",
        "native_name": "English",
        "script_name": "Latin",
        "mix_label": "Indian English",
        "tone_note": (
            "Use warm, natural everyday Indian English suited for calling family. "
            "Keep phrasing simple, caring, and conversational."
        ),
        "default_speaker": "aparna_en_companion",
        "has_native_speakers": True,
        "speakers": (
            {
                "id": "aparna_en_companion",
                "label": "Aparna (Companion)",
                "style": "Warm, reassuring",
                "is_fallback": False,
            },
            {
                "id": "roopa_en_conversational",
                "label": "Roopa (Conversation)",
                "style": "Natural, friendly dialogue",
                "is_fallback": False,
            },
            {
                "id": "dev_en_conversational",
                "label": "Dev (Conversation)",
                "style": "Calm, everyday dialogue",
                "is_fallback": False,
            },
            {
                "id": "shubh_en_narration_gentle",
                "label": "Shubh (Gentle Narration)",
                "style": "Soft, steady reading",
                "is_fallback": False,
            },
            {
                "id": "simran_en_conversation",
                "label": "Simran (Conversation)",
                "style": "Clear, conversational",
                "is_fallback": False,
            },
            {
                "id": "shalini_en_companion",
                "label": "Shalini (Companion)",
                "style": "Gentle, attentive",
                "is_fallback": False,
            },
        ),
    },
)

_LANGUAGES_BY_CODE: dict[str, dict[str, Any]] = {
    spec["code"]: spec for spec in _LANGUAGE_SPECS
}

SUPPORTED_LANGUAGE_CODES: tuple[str, ...] = tuple(
    spec["code"] for spec in _LANGUAGE_SPECS
)

_SCRIPT_REGEXES: dict[str, re.Pattern[str]] = {
    "te-IN": re.compile(r"[\u0C00-\u0C7F]"),
    "hi-IN": re.compile(r"[\u0900-\u097F]"),
    "mr-IN": re.compile(r"[\u0900-\u097F]"),
    "ta-IN": re.compile(r"[\u0B80-\u0BFF]"),
    "kn-IN": re.compile(r"[\u0C80-\u0CFF]"),
    "ml-IN": re.compile(r"[\u0D00-\u0D7F]"),
    "bn-IN": re.compile(r"[\u0980-\u09FF]"),
    "gu-IN": re.compile(r"[\u0A80-\u0AFF]"),
    "pa-IN": re.compile(r"[\u0A00-\u0A7F]"),
    "od-IN": re.compile(r"[\u0B00-\u0B7F]"),
    "en-IN": re.compile(r"[A-Za-z]"),
}


def is_supported_language(code: str) -> bool:
    """Return True if `code` is one of the 11 verified major Sarvam languages."""
    return (code or "").strip() in _LANGUAGES_BY_CODE


def validate_language_code(
    code: str,
    *,
    allow_unknown: bool = False,
    allow_auto: bool = False,
) -> str:
    """Validate and normalize a Sarvam language code, raising ValueError if invalid."""
    normalized = (code or "").strip()
    if allow_unknown and normalized == "unknown":
        return "unknown"
    if allow_auto and normalized == "auto":
        return "auto"
    if normalized in _LANGUAGES_BY_CODE:
        return normalized
    if normalized == "or-IN":
        raise ValueError(
            "Unsupported language_code 'or-IN'. Sarvam uses 'od-IN' for Odia."
        )
    allowed = ", ".join(SUPPORTED_LANGUAGE_CODES)
    raise ValueError(
        f"Unsupported language_code {code!r}. Choose one of: {allowed}."
    )


def validate_tone_pref(tone_pref: str) -> str:
    """Validate `tone_pref` against supported values."""
    normalized = (tone_pref or "").strip().lower()
    if normalized in ALLOWED_TONE_PREFS:
        return normalized
    allowed = ", ".join(ALLOWED_TONE_PREFS)
    raise ValueError(
        f"Unsupported tone_pref {tone_pref!r}. Choose one of: {allowed}."
    )


def _clone_language(spec: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(spec)
    out["speakers"] = [
        {**speaker, "language_code": spec["code"]} for speaker in spec["speakers"]
    ]
    return out


def get_language(code: str) -> dict[str, Any]:
    """Return a copy of the language metadata entry for `code`."""
    validated = validate_language_code(code)
    return _clone_language(_LANGUAGES_BY_CODE[validated])


def list_languages() -> list[dict[str, Any]]:
    """Return metadata for all 11 supported languages."""
    return [_clone_language(spec) for spec in _LANGUAGE_SPECS]


def get_speakers_for_language(code: str) -> list[dict[str, Any]]:
    """Return verified speaker personas (or explicit fallbacks) for `code`."""
    validated = validate_language_code(code)
    spec = _LANGUAGES_BY_CODE[validated]
    return [
        {**speaker, "language_code": validated} for speaker in spec["speakers"]
    ]


def get_speaker_ids_for_language(code: str) -> tuple[str, ...]:
    """Return exact speaker ID tuple for `code`."""
    validated = validate_language_code(code)
    return tuple(s["id"] for s in _LANGUAGES_BY_CODE[validated]["speakers"])


def get_default_speaker(code: str) -> str:
    """Return the default verified speaker ID for `code`."""
    validated = validate_language_code(code)
    return str(_LANGUAGES_BY_CODE[validated]["default_speaker"])


def is_valid_speaker_for_language(speaker: str, code: str) -> bool:
    """Return True if `speaker` is curated for `code`."""
    validated = validate_language_code(code)
    return (speaker or "").strip() in get_speaker_ids_for_language(validated)


def get_speaker_meta(speaker: str, code: str) -> dict[str, Any] | None:
    """Return speaker metadata for `speaker` within `code`, or None."""
    validated = validate_language_code(code)
    target = (speaker or "").strip()
    for entry in _LANGUAGES_BY_CODE[validated]["speakers"]:
        if entry["id"] == target:
            return {**entry, "language_code": validated}
    return None


def validate_speaker_for_language(speaker: str, code: str) -> str:
    """Validate that `speaker` is allowed for `code`, raising ValueError otherwise."""
    validated = validate_language_code(code)
    target = (speaker or "").strip()
    allowed_ids = get_speaker_ids_for_language(validated)
    if target in allowed_ids:
        return target
    allowed_str = ", ".join(allowed_ids)
    raise ValueError(
        f"Unsupported speaker {speaker!r} for language '{validated}'. "
        f"Choose one of: {allowed_str}."
    )


def has_target_script(text: str, language_code: str) -> bool:
    """Return True if `text` contains at least one character in the target script."""
    validated = validate_language_code(language_code)
    pattern = _SCRIPT_REGEXES[validated]
    return bool(pattern.search(text or ""))
