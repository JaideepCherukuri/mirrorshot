# Load environment variables first
from dotenv import load_dotenv

load_dotenv()


from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from config import IS_DEBUG_ENABLED
from routes import screenshot, generate_code, home, evals

app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)


@app.on_event("startup")
async def log_debug_mode() -> None:
    debug_status = "ENABLED" if IS_DEBUG_ENABLED else "DISABLED"
    print(f"Backend startup complete. Debug mode is {debug_status}.")

# Configure CORS settings
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

import os
from google import genai
from google.genai import types as genai_types

@app.get("/test-gemini")
async def test_gemini():
    """Debug: test EXACT production Gemini path from Cloud Run"""
    from llm import Llm
    from agent.providers.factory import create_provider_session
    from agent.tools.definitions import canonical_tool_definitions
    from agent.providers.gemini import serialize_gemini_tools
    from prompts.system_prompt import SYSTEM_PROMPT
    from prompts.create.text import build_text_prompt_messages

    api_key = os.environ.get("GEMINI_API_KEY", "")
    results = {}

    # Build the EXACT same prompt the pipeline builds
    prompt_messages = build_text_prompt_messages(
        text_prompt="Swiggy homepage",
        stack="react_tailwind",
        image_generation_enabled=True,
    )

    # Log the actual prompt size
    for i, msg in enumerate(prompt_messages):
        content = msg.get("content", "")
        if isinstance(content, str):
            results[f"msg_{i}_size"] = len(content)
        elif isinstance(content, list):
            results[f"msg_{i}_parts"] = len(content)
            for j, part in enumerate(content):
                if isinstance(part, dict):
                    if part.get("type") == "text":
                        results[f"msg_{i}_part_{j}_text_len"] = len(part.get("text", ""))
                    elif part.get("type") == "image_url":
                        results[f"msg_{i}_part_{j}_image_len"] = len(part.get("image_url", {}).get("url", ""))

    # Test with STREAMING (exact production path)
    for model_enum in [Llm.GEMINI_3_1_PRO_PREVIEW_HIGH, Llm.GEMINI_3_1_FLASH_LITE_PREVIEW_HIGH]:
        model_name = model_enum.value
        try:
            session = create_provider_session(
                model=model_enum,
                prompt_messages=prompt_messages,
                should_generate_images=True,
                openai_api_key=None,
                openai_base_url=None,
                anthropic_api_key=None,
                gemini_api_key=api_key,
            )

            async def noop_event(event):
                pass

            turn = await session.stream_turn(noop_event)
            results[model_name] = {
                "status": "ok",
                "text_len": len(turn.assistant_text),
                "tool_calls": [tc.name for tc in turn.tool_calls],
            }
            await session.close()
        except Exception as e:
            results[model_name] = {"status": "error", "error": str(e)[:500]}

    return results

# Add routes
app.include_router(generate_code.router)
app.include_router(screenshot.router)
app.include_router(home.router)
app.include_router(evals.router)
