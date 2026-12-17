# Nushell script
def --wrapped main [...args] {
    $env.DEBUGPY_ADAPTER_ENDPOINTS = $env.VSCODE_DEBUGPY_ADAPTER_ENDPOINTS
    if $nu.os-info.name == "windows" {
        ^python $env.BUNDLED_DEBUGPY_PATH --listen 0 --wait-for-client ...$args
    } else {
        ^python3 $env.BUNDLED_DEBUGPY_PATH --listen 0 --wait-for-client ...$args
    }
}
