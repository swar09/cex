#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    blueno::app::run_from_cli().await
}
