#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() > 1 {
        let first = args[1].as_str();
        if matches!(
            first,
            "--mcp"
                | "mcp"
                | "web"
                | "serve"
                | "menu"
                | "tui"
                | "ui"
                | "setup"
                | "start"
                | "stop"
                | "restart"
                | "status"
                | "logs"
                | "update"
                | "upgrade"
                | "version"
                | "-v"
                | "--version"
                | "-h"
                | "--help"
                | "help"
                | "--data"
        ) || args.iter().any(|a| a == "--mcp")
        {
            match shellpilot_server::cli::dispatch(&args) {
                shellpilot_server::cli::CliAction::RunMcpStdio => {
                    shellpilot_server::run_mcp_cli();
                    return;
                }
                shellpilot_server::cli::CliAction::Exit(code) => {
                    std::process::exit(code);
                }
                shellpilot_server::cli::CliAction::RunServer {
                    bind,
                    port,
                    data_dir,
                } => {
                    shellpilot_server::cli::run_headless_server(bind, port, data_dir);
                    return;
                }
            }
        }
    }
    shellpilot_app_lib::run()
}
