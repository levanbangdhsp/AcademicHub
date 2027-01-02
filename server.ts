import express from 'express';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

app.use(express.json({ limit: '50mb' }));

const DEFAULT_MODEL = 'gemini-helium';


const VALID_MODELS = new Set([
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-argon',
]);

const resolveModel = (requested?: string): string => {
  if (typeof requested === 'string' && VALID_MODELS.has(requested)) {
    return requested;
  }
  return DEFAULT_MODEL;
};

const normalizeJsonSchema = (node: any): any => {
  if (Array.isArray(node)) {
    return node.map(normalizeJsonSchema);
  }
  if (!node || typeof node !== 'object') {
    return node;
  }
  const normalized: Record<string, any> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' && typeof value === 'string') {
      normalized[key] = value.toLowerCase();
    } else if (key === 'properties' && value && typeof value === 'object') {
      const props: Record<string, any> = {};
      for (const [propKey, propVal] of Object.entries(value)) {
        props[propKey] = normalizeJsonSchema(propVal);
      }
      normalized[key] = props;
    } else {
      normalized[key] = normalizeJsonSchema(value);
    }
  }
  return normalized;
};

const normalizeTools = (tools: any): any[] | undefined => {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  const result: any[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') continue;
    if (tool.type === 'google_search' || tool.googleSearch !== undefined) {
      result.push({ type: 'google_search' });
    } else if (tool.type === 'url_context' || tool.urlContext !== undefined) {
      result.push({ type: 'url_context' });
    } else if (tool.type === 'google_maps' || tool.googleMaps !== undefined) {
      result.push({ type: 'google_maps', ...(tool.googleMaps || {}) });
    } else if (tool.type === 'function') {
      result.push(tool);
    }
  }
  return result.length > 0 ? result : undefined;
};

const extractSources = (steps: any[]): Array<{ url: string; title?: string }> => {
  const seen = new Set<string>();
  const sources: Array<{ url: string; title?: string }> = [];
  for (const step of steps ?? []) {
    if (step?.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block?.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann?.type === 'url_citation' && ann.url && !seen.has(ann.url)) {
              seen.add(ann.url);
              sources.push({ url: ann.url, title: ann.title });
            }
          }
        }
      }
    }
  }
  return sources;
};

let searchCooldownUntil = 0;
const SEARCH_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes

const isQuotaOrRateLimitError = (error: any): boolean => {
  const status = error?.status ?? error?.code;
  const message = String(error?.message ?? '');
  return (
    status === 429 ||
    message.includes('429') ||
    message.includes('quota') ||
    message.includes('RESOURCE_EXHAUSTED')
  );
};

const createInteraction = async (params: any, requestOptions?: { maxRetries?: number }) => {
  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
  return await ai.interactions.create(params, requestOptions);
};

// Server-side Gemini endpoint using the Interactions API
app.post('/api/gemini/generate', async (req, res) => {
  try {
    const {
      model,
      input,
      contents,
      system_instruction,
      tools,
      response_format,
      generation_config,
      config,
      fallback_response_format,
      fallback_system_instruction,
      allow_search_fallback = true,
    } = req.body ?? {};

    const resolvedInput = input ?? contents;
    if (!resolvedInput) {
      return res.status(400).json({ success: false, error: 'Input is required' });
    }

    const baseParams: Record<string, any> = {
      model: resolveModel(model),
      input: resolvedInput,
      store: false,
    };

    const resolvedSystemInstruction = system_instruction ?? config?.systemInstruction;
    if (resolvedSystemInstruction) {
      baseParams.system_instruction = resolvedSystemInstruction;
    }

    if (generation_config && typeof generation_config === 'object') {
      baseParams.generation_config = generation_config;
    }

    const resolvedTools = normalizeTools(tools ?? config?.tools);
    const usesGoogleSearch = Boolean(
      resolvedTools?.some((t) => t.type === 'google_search')
    );

    const runDirectFallback = async (reason: string) => {
      const fallbackParams: Record<string, any> = {
        ...baseParams,
        model: 'gemini-3.5-flash-lite',
      };
      if (fallback_system_instruction) {
        fallbackParams.system_instruction = fallback_system_instruction;
      }
      if (fallback_response_format) {
        fallbackParams.response_format = fallback_response_format;
      } else if (response_format) {
        fallbackParams.response_format = response_format;
      } else if (config?.responseMimeType === 'application/json') {
        const format: Record<string, any> = {
          type: 'text',
          mime_type: 'application/json',
        };
        if (config.responseSchema) {
          format.schema = normalizeJsonSchema(config.responseSchema);
        }
        fallbackParams.response_format = format;
      }
      delete fallbackParams.generation_config;

      const fallbackInteraction = await createInteraction(fallbackParams);
      return res.json({
        success: true,
        text: fallbackInteraction.output_text ?? '',
        sources: [],
        groundingChunks: [],
        usedWebSearch: false,
        fallbackReason: reason,
      });
    };

    if (usesGoogleSearch && allow_search_fallback && Date.now() < searchCooldownUntil) {
      return await runDirectFallback('search_quota');
    }

    const requestParams: Record<string, any> = { ...baseParams };
    if (resolvedTools) {
      requestParams.tools = resolvedTools;
    }

    if (response_format) {
      requestParams.response_format = response_format;
    } else if (config?.responseMimeType === 'application/json') {
      const format: Record<string, any> = {
        type: 'text',
        mime_type: 'application/json',
      };
      if (config.responseSchema) {
        format.schema = normalizeJsonSchema(config.responseSchema);
      }
      requestParams.response_format = format;
    }

    try {
      const interaction = await createInteraction(
        requestParams,
        usesGoogleSearch && allow_search_fallback ? { maxRetries: 0 } : undefined
      );
      const sources = extractSources(interaction.steps ?? []);
      const groundingChunks = sources.map((s) => ({
        web: { uri: s.url, title: s.title || s.url },
      }));

      res.json({
        success: true,
        text: interaction.output_text ?? '',
        sources,
        groundingChunks,
        usedWebSearch: usesGoogleSearch,
      });
    } catch (searchError: any) {
      if (usesGoogleSearch && allow_search_fallback && isQuotaOrRateLimitError(searchError)) {
        searchCooldownUntil = Date.now() + SEARCH_COOLDOWN_MS;
        console.warn(
          'Google Search grounding quota reached (429). Falling back to direct Gemini generation for 15 minutes.'
        );
        return await runDirectFallback('search_quota');
      }
      throw searchError;
    }
  } catch (error: any) {
    const statusCode =
      typeof error?.status === 'number' && error.status >= 400 && error.status < 600
        ? error.status
        : 500;
    console.error('Server Gemini Error:', error?.message || error);
    res.status(statusCode).json({
      success: false,
      error: error?.message || 'Gemini API Error',
    });
  }
});

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
