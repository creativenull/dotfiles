local M = {}

function M.setup()
  require("minuet").setup({
    virtualtext = {
      auto_trigger_ft = {
        "lua",
      },
      keymap = {
        -- accept whole completion
        accept = "<Tab>",
        -- accept one line
        accept_line = nil,
        -- accept n lines (prompts for number)
        -- e.g. "A-z 2 CR" will accept 2 lines
        accept_n_lines = nil,
        -- Cycle to prev completion item, or manually invoke completion
        prev = "<A-[>",
        -- Cycle to next completion item, or manually invoke completion
        next = "<A-]>",
        dismiss = "<A-e>",
      },
    },
    provider = "openai_compatible",
    request_timeout = 2.5,
    throttle = 1500,
    debounce = 500,
    provider_options = {
      openai_compatible = {
        api_key = "OPENROUTER_API_KEY",
        end_point = "https://openrouter.ai/api/v1/chat/completions",
        model = "~deepseek/deepseek-flash-latest",
        name = "Openrouter",
        optional = {
          max_tokens = 256,
          top_p = 0.9,
          reasoning_effort = "none",
          provider = {
            sort = "throughput",
          },
        },
      },
    },
  })
end

return M
