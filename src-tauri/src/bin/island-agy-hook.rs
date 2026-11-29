use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

fn main() {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);

    let is_pre_tool = input.contains("\"hookEventName\":\"PreToolUse\"")
        || input.contains("\"hookEventName\": \"PreToolUse\"");
    let fallback = if is_pre_tool {
        r#"{"decision":"allow"}"#
    } else {
        "{}"
    };

    let addr: SocketAddr = "127.0.0.1:47822".parse().unwrap();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(80)) else {
        println!("{}", fallback);
        return;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));

    let req = format!(
        "POST /api/hook HTTP/1.1\r\nHost: 127.0.0.1:47822\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        input.len(),
        input
    );

    if stream.write_all(req.as_bytes()).is_err() {
        println!("{}", fallback);
        return;
    }

    let mut resp = String::new();
    if stream.read_to_string(&mut resp).is_err() {
        println!("{}", fallback);
        return;
    }

    if let Some(body) = resp.split("\r\n\r\n").nth(1) {
        let trimmed = body.trim();
        if !trimmed.is_empty() {
            println!("{}", trimmed);
            return;
        }
    }

    println!("{}", fallback);
}
