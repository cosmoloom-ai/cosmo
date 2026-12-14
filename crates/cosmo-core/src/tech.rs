//! Technology logos for diagram nodes: a subset of Simple Icons 16.40.0 (CC0-1.0,
//! https://simpleicons.org), ported from the Cosmo demo. Logos are trademarks of their owners and
//! are shown small, next to a node label, only to name the technology. Simple Icons has no AWS or
//! Azure mark (the vendors asked for them to be removed): those two are a plain cloud glyph in
//! the vendor's colour. Managed database services (Amazon DynamoDB, Azure Cosmos DB, Firestore…)
//! and databases without a free mark (SQL Server, Oracle) are named with Cosmo's own database
//! glyph in the vendor's colour; a vendor icon pack the user imports can show the real icon.

/// (slug, title, brand colour)
pub const TECH: &[(&str, &str, &str)] = &[
    ("python", "Python", "3776AB"),
    ("javascript", "JavaScript", "F7DF1E"),
    ("typescript", "TypeScript", "3178C6"),
    ("openjdk", "Java", "000000"),
    ("kotlin", "Kotlin", "7F52FF"),
    ("go", "Go", "00ADD8"),
    ("rust", "Rust", "000000"),
    ("dotnet", ".NET / C#", "512BD4"),
    ("c", "C", "A8B9CC"),
    ("cplusplus", "C++", "00599C"),
    ("swift", "Swift", "F05138"),
    ("dart", "Dart", "0175C2"),
    ("php", "PHP", "777BB4"),
    ("ruby", "Ruby", "CC342D"),
    ("scala", "Scala", "DC322F"),
    ("elixir", "Elixir", "8847B9"),
    ("react", "React", "61DAFB"),
    ("nextdotjs", "Next.js", "000000"),
    ("vuedotjs", "Vue.js", "4FC08D"),
    ("angular", "Angular", "0F0F11"),
    ("svelte", "Svelte", "FF3E00"),
    ("tailwindcss", "Tailwind CSS", "06B6D4"),
    ("html5", "HTML5", "E34F26"),
    ("vite", "Vite", "9135FF"),
    ("flutter", "Flutter", "02569B"),
    ("nodedotjs", "Node.js", "5FA04E"),
    ("deno", "Deno", "000000"),
    ("bun", "Bun", "000000"),
    ("express", "Express", "0A0A0A"),
    ("nestjs", "NestJS", "E0234E"),
    ("fastapi", "FastAPI", "009688"),
    ("django", "Django", "092E20"),
    ("flask", "Flask", "3BABC3"),
    ("spring", "Spring", "6DB33F"),
    ("laravel", "Laravel", "FF2D20"),
    ("rubyonrails", "Ruby on Rails", "D30001"),
    ("graphql", "GraphQL", "E10098"),
    ("openapiinitiative", "OpenAPI", "6BA539"),
    ("aws", "AWS", "FF9900"),
    ("azure", "Azure", "0078D4"),
    ("googlecloud", "Google Cloud", "4285F4"),
    ("cloudflare", "Cloudflare", "F38020"),
    ("digitalocean", "DigitalOcean", "0080FF"),
    ("alibabacloud", "Alibaba Cloud", "FF6A00"),
    ("hetzner", "Hetzner", "D50C2D"),
    ("vercel", "Vercel", "000000"),
    ("netlify", "Netlify", "000000"),
    ("firebase", "Firebase", "DD2C00"),
    ("supabase", "Supabase", "3FCF8E"),
    ("redhatopenshift", "Red Hat Open Shift", "EE0000"),
    ("postgresql", "PostgreSQL", "4169E1"),
    ("mysql", "MySQL", "4479A1"),
    ("mariadb", "MariaDB", "003545"),
    ("mongodb", "MongoDB", "47A248"),
    ("redis", "Redis", "FF4438"),
    ("sqlite", "SQLite", "003B57"),
    ("apachecassandra", "Apache Cassandra", "1287B1"),
    ("elasticsearch", "Elasticsearch", "005571"),
    ("opensearch", "OpenSearch", "005EB8"),
    ("neo4j", "Neo4j", "4581C3"),
    ("couchbase", "Couchbase", "EA2328"),
    ("clickhouse", "ClickHouse", "FFCC01"),
    ("duckdb", "DuckDB", "FFF000"),
    ("snowflake", "Snowflake", "29B5E8"),
    ("databricks", "Databricks", "FF3621"),
    ("minio", "MinIO", "C72E49"),
    ("qdrant", "Qdrant", "DC244C"),
    ("milvus", "Milvus", "00A1EA"),
    ("microsoftsqlserver", "Microsoft SQL Server", "CC2927"),
    ("oracledatabase", "Oracle Database", "F80000"),
    ("amazonrds", "Amazon RDS", "FF9900"),
    ("amazonaurora", "Amazon Aurora", "FF9900"),
    ("amazonredshift", "Amazon Redshift", "FF9900"),
    ("azuresqldatabase", "Azure SQL Database", "0078D4"),
    ("azurepostgresql", "Azure Database for PostgreSQL", "0078D4"),
    ("azuremysql", "Azure Database for MySQL", "0078D4"),
    ("googlecloudsql", "Cloud SQL", "4285F4"),
    ("googlespanner", "Spanner", "4285F4"),
    ("googlealloydb", "AlloyDB", "4285F4"),
    ("googlebigquery", "BigQuery", "4285F4"),
    ("amazondynamodb", "Amazon DynamoDB", "FF9900"),
    ("amazondocumentdb", "Amazon DocumentDB", "FF9900"),
    ("amazonelasticache", "Amazon ElastiCache", "FF9900"),
    ("amazonneptune", "Amazon Neptune", "FF9900"),
    ("amazonkeyspaces", "Amazon Keyspaces", "FF9900"),
    ("azurecosmosdb", "Azure Cosmos DB", "0078D4"),
    ("azurecacheforredis", "Azure Cache for Redis", "0078D4"),
    ("azuretablestorage", "Azure Table Storage", "0078D4"),
    ("googlefirestore", "Firestore", "4285F4"),
    ("googlebigtable", "Bigtable", "4285F4"),
    ("googlememorystore", "Memorystore", "4285F4"),
    ("apachekafka", "Apache Kafka", "231F20"),
    ("rabbitmq", "RabbitMQ", "FF6600"),
    ("natsdotio", "NATS.io", "27AAE1"),
    ("apachepulsar", "Apache Pulsar", "188FFF"),
    ("mqtt", "MQTT", "660066"),
    ("celery", "Celery", "37814A"),
    ("docker", "Docker", "6172FF"),
    ("kubernetes", "Kubernetes", "326CE5"),
    ("helm", "Helm", "0F1689"),
    ("terraform", "Terraform", "844FBA"),
    ("ansible", "Ansible", "EE0000"),
    ("githubactions", "GitHub Actions", "2088FF"),
    ("gitlab", "GitLab", "FC6D26"),
    ("jenkins", "Jenkins", "D24939"),
    ("argo", "Argo", "EF7B4D"),
    ("nginx", "NGINX", "009639"),
    ("linux", "Linux", "FCC624"),
    ("prometheus", "Prometheus", "E6522C"),
    ("grafana", "Grafana", "F46800"),
    ("opentelemetry", "OpenTelemetry", "000000"),
    ("sentry", "Sentry", "362D59"),
    ("keycloak", "Keycloak", "4D4D4D"),
    ("auth0", "Auth0", "EB5424"),
    ("pytorch", "PyTorch", "EE4C2C"),
    ("tensorflow", "TensorFlow", "FF6F00"),
    ("keras", "Keras", "D00000"),
    ("scikitlearn", "scikit-learn", "F7931E"),
    ("huggingface", "Hugging Face", "FFD21E"),
    ("onnx", "ONNX", "005CED"),
    ("mlflow", "MLflow", "0194E2"),
    ("weightsandbiases", "Weights & Biases", "FFBE00"),
    ("ray", "Ray", "028CF0"),
    ("bentoml", "BentoML", "000000"),
    ("dvc", "DVC", "13ADC7"),
    ("langchain", "LangChain", "7FC8FF"),
    ("ollama", "Ollama", "000000"),
    ("anthropic", "Anthropic", "191919"),
    ("claude", "Claude", "D97757"),
    ("googlegemini", "Google Gemini", "8E75B2"),
    ("mistralai", "Mistral AI", "FA520F"),
    ("nvidia", "NVIDIA", "76B900"),
    ("jupyter", "Jupyter", "F37626"),
    ("pandas", "pandas", "150458"),
    ("numpy", "NumPy", "013243"),
    ("scipy", "SciPy", "8CAAE6"),
    ("polars", "Polars", "0075FF"),
    ("dask", "Dask", "FC6E6B"),
    ("streamlit", "Streamlit", "FF4B4B"),
    ("gradio", "Gradio", "F97316"),
    ("android", "Android", "3DDC84"),
    ("apple", "Apple", "000000"),
];

/// The logo picker's groups, in the order shown (`dtech.<id>` names a group), and their logos.
pub const GROUPS: &[(&str, &[&str])] = &[
    ("languages", &["python", "javascript", "typescript", "openjdk", "kotlin", "go", "rust", "dotnet", "c", "cplusplus", "swift", "dart", "php", "ruby", "scala", "elixir"]),
    ("frontend", &["react", "nextdotjs", "vuedotjs", "angular", "svelte", "tailwindcss", "html5", "vite", "flutter"]),
    ("backend", &["nodedotjs", "deno", "bun", "express", "nestjs", "fastapi", "django", "flask", "spring", "laravel", "rubyonrails", "graphql", "openapiinitiative"]),
    ("cloud", &["aws", "azure", "googlecloud", "cloudflare", "digitalocean", "alibabacloud", "hetzner", "vercel", "netlify", "firebase", "supabase", "redhatopenshift", "minio"]),
    (
        "sql",
        &[
            "postgresql",
            "mysql",
            "mariadb",
            "sqlite",
            "microsoftsqlserver",
            "oracledatabase",
            "clickhouse",
            "duckdb",
            "snowflake",
            "databricks",
            "amazonrds",
            "amazonaurora",
            "amazonredshift",
            "azuresqldatabase",
            "azurepostgresql",
            "azuremysql",
            "googlecloudsql",
            "googlespanner",
            "googlealloydb",
            "googlebigquery",
        ],
    ),
    (
        "nosql",
        &[
            "mongodb",
            "redis",
            "apachecassandra",
            "couchbase",
            "neo4j",
            "elasticsearch",
            "opensearch",
            "qdrant",
            "milvus",
            "amazondynamodb",
            "amazondocumentdb",
            "amazonelasticache",
            "amazonneptune",
            "amazonkeyspaces",
            "azurecosmosdb",
            "azurecacheforredis",
            "azuretablestorage",
            "googlefirestore",
            "googlebigtable",
            "googlememorystore",
        ],
    ),
    ("messaging", &["apachekafka", "rabbitmq", "natsdotio", "apachepulsar", "mqtt", "celery"]),
    ("devops", &["docker", "kubernetes", "helm", "terraform", "ansible", "githubactions", "gitlab", "jenkins", "argo", "nginx", "linux"]),
    ("observability", &["prometheus", "grafana", "opentelemetry", "sentry"]),
    ("security", &["keycloak", "auth0"]),
    ("ai", &["pytorch", "tensorflow", "keras", "scikitlearn", "huggingface", "onnx", "mlflow", "weightsandbiases", "ray", "bentoml", "dvc", "langchain", "ollama", "anthropic", "claude", "googlegemini", "mistralai", "nvidia"]),
    ("data", &["jupyter", "pandas", "numpy", "scipy", "polars", "dask", "streamlit", "gradio"]),
    ("platforms", &["android", "apple"]),
];

/// A name as Simple Icons makes its slugs: "Node.js" → nodedotjs, "C++" → cplusplus.
fn norm(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_ascii_lowercase().chars() {
        match c {
            '+' => out.push_str("plus"),
            '#' => out.push_str("sharp"),
            '.' => out.push_str("dot"),
            '&' => out.push_str("and"),
            c if c.is_ascii_alphanumeric() => out.push(c),
            _ => {}
        }
    }
    out
}

/// The logo a technology name means: its slug, else its title ("C++", "AWS").
pub fn find(name: &str) -> Option<&'static str> {
    let n = norm(name);
    TECH.iter()
        .find(|(slug, _, _)| *slug == n)
        .or_else(|| TECH.iter().find(|(_, title, _)| norm(title) == n))
        .map(|(s, _, _)| *s)
}

/// Title and brand colour of a logo.
pub fn get(slug: &str) -> Option<(&'static str, &'static str)> {
    TECH.iter().find(|t| t.0 == slug).map(|t| (t.1, t.2))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_logo_is_in_exactly_one_group() {
        for (slug, _, hex) in TECH {
            assert_eq!(GROUPS.iter().filter(|g| g.1.contains(slug)).count(), 1, "{slug}");
            assert!(u32::from_str_radix(hex, 16).is_ok(), "{slug}");
        }
        assert_eq!(GROUPS.iter().map(|g| g.1.len()).sum::<usize>(), TECH.len());
        assert_eq!(find("Java"), Some("openjdk"));
        assert_eq!(find("aws"), Some("aws"));
        assert_eq!(find("MongoDB"), Some("mongodb"));
        assert_eq!(find("C"), Some("c"));
        assert_eq!(find("C++"), Some("cplusplus"));
        assert_eq!(find("Node.js"), Some("nodedotjs"));
        assert_eq!(find(".NET / C#"), Some("dotnet"));
        assert_eq!(find("scikit-learn"), Some("scikitlearn"));
        assert_eq!(find("Amazon DynamoDB"), Some("amazondynamodb"));
        assert_eq!(find("Azure Cosmos DB"), Some("azurecosmosdb"));
        assert_eq!(find("Google BigQuery"), Some("googlebigquery"));
        assert!(!GROUPS.iter().any(|g| g.0 == "database"), "databases are split into SQL and NoSQL");
        // every title finds its own logo (what the picker writes)
        for (slug, title, _) in TECH {
            assert_eq!(find(title), Some(*slug), "{title}");
        }
    }
}
