use clap::{Parser, Subcommand};
use std::path::PathBuf;

#[derive(Parser)]
#[command(
    version,
    about = "Loopback asset catalog and reviewed annotation service"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    Serve {
        #[arg(long)]
        root: PathBuf,
        #[arg(long)]
        state: PathBuf,
        #[arg(long, default_value_t = 8787)]
        port: u16,
        #[arg(long)]
        admin_dist: Option<PathBuf>,
    },
    Token {
        #[command(subcommand)]
        command: TokenCommand,
    },
}
#[derive(Subcommand)]
enum TokenCommand {
    Create {
        #[arg(long)]
        state: PathBuf,
        #[arg(long, value_parser = ["admin", "agent", "capture-worker"])]
        role: String,
        #[arg(long)]
        output_file: PathBuf,
    },
    Revoke {
        #[arg(long)]
        state: PathBuf,
        #[arg(long)]
        id: String,
    },
}
async fn shutdown_requested() -> asset_nexus_server::Result<()> {
    #[cfg(windows)]
    {
        let mut ctrl_c = tokio::signal::windows::ctrl_c()?;
        let mut ctrl_break = tokio::signal::windows::ctrl_break()?;
        tokio::select! {
            _ = ctrl_c.recv() => {}
            _ = ctrl_break.recv() => {}
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        tokio::signal::ctrl_c().await?;
        Ok(())
    }
}
#[tokio::main]
async fn main() {
    if run().await.is_err() {
        eprintln!("Operation failed; check arguments and local state. No assets were overwritten.");
        std::process::exit(1);
    }
}
async fn run() -> asset_nexus_server::Result<()> {
    match Cli::parse().command {
        Command::Serve {
            root,
            state,
            port,
            admin_dist,
        } => {
            let server =
                asset_nexus_server::http::RunningServer::start(&root, &state, port, admin_dist)
                    .await?;
            println!("Listening on {}", server.origin());
            shutdown_requested().await?;
            server.stop().await;
            Ok(())
        }
        Command::Token { command } => {
            match command {
                TokenCommand::Create {
                    state,
                    role,
                    output_file,
                } => {
                    let id =
                        asset_nexus_server::storage::create_token(&state, &role, &output_file)?;
                    println!("Token created: {id}. Secret saved to the requested file.");
                }
                TokenCommand::Revoke { state, id } => {
                    asset_nexus_server::storage::revoke_token(&state, &id)?;
                    println!("Token revoked.");
                }
            };
            Ok(())
        }
    }
}
