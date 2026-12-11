//! Technology logos for diagram nodes: a subset of Simple Icons 16.40.0 (CC0-1.0,
//! https://simpleicons.org), ported from the Cosmo demo. Logos are trademarks of their owners and
//! are shown small, next to a node label, only to name the technology.

/// (slug, title, brand colour)
pub const TECH: &[(&str, &str, &str)] = &[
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
    ("anthropic", "Anthropic", "191919"),
    ("claude", "Claude", "D97757"),
    ("googlegemini", "Google Gemini", "8E75B2"),
    ("mistralai", "Mistral AI", "FA520F"),
    ("ollama", "Ollama", "000000"),
    ("langchain", "LangChain", "7FC8FF"),
    ("qdrant", "Qdrant", "DC244C"),
    ("milvus", "Milvus", "00A1EA"),
    ("postgresql", "PostgreSQL", "4169E1"),
    ("redis", "Redis", "FF4438"),
    ("elasticsearch", "Elasticsearch", "005571"),
    ("opensearch", "OpenSearch", "005EB8"),
    ("jupyter", "Jupyter", "F37626"),
    ("pandas", "pandas", "150458"),
    ("numpy", "NumPy", "013243"),
    ("scipy", "SciPy", "8CAAE6"),
    ("polars", "Polars", "0075FF"),
    ("dask", "Dask", "FC6E6B"),
    ("databricks", "Databricks", "FF3621"),
    ("snowflake", "Snowflake", "29B5E8"),
    ("duckdb", "DuckDB", "FFF000"),
    ("streamlit", "Streamlit", "FF4B4B"),
    ("gradio", "Gradio", "F97316"),
    ("fastapi", "FastAPI", "009688"),
    ("python", "Python", "3776AB"),
    ("kubernetes", "Kubernetes", "326CE5"),
    ("docker", "Docker", "6172FF"),
    ("minio", "MinIO", "C72E49"),
    ("prometheus", "Prometheus", "E6522C"),
    ("grafana", "Grafana", "F46800"),
    ("nvidia", "NVIDIA", "76B900"),
];

pub fn find(name: &str) -> Option<&'static str> {
    let n: String = name.to_ascii_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    TECH.iter().find(|(slug, title, _)| *slug == n || title.to_ascii_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>() == n).map(|(s, _, _)| *s)
}
