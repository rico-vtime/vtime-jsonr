use memmap2::Mmap;
use std::fs::File;
use std::path::Path;

pub enum JsonSource {
    Mmap(Mmap),
    Bytes(Vec<u8>),
}

impl JsonSource {
    pub fn from_file(path: &Path) -> Result<Self, std::io::Error> {
        let file = File::open(path)?;
        let len = file.metadata()?.len();
        if len == 0 {
            return Ok(Self::Bytes(Vec::new()));
        }
        // Use mmap for files on disk; safe here because we open read-only
        let mmap = unsafe { Mmap::map(&file)? };
        Ok(Self::Mmap(mmap))
    }

    pub fn from_bytes(bytes: Vec<u8>) -> Self {
        Self::Bytes(bytes)
    }

    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        match self {
            Self::Mmap(m) => &m[..],
            Self::Bytes(b) => &b[..],
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.as_bytes().len()
    }
}
