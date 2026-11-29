import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { 
  isCacheValid, 
  loadDataFromCache,
  loadGeocodingCache
} from '@/utils/serverCache';
import fs from 'fs';
import path from 'path';

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

async function requireStaff(request: NextRequest) {
  const user = await requireAuth(request);
  if (!user || (user.role !== 'ADMIN' && user.role !== 'MANAGER')) {
    return null;
  }
  return user;
}

export async function GET(request: NextRequest) {
  try {
    if (!(await requireStaff(request))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const isValid = isCacheValid();
    const cachedData = loadDataFromCache();
    const geocodingCache = loadGeocodingCache();
    
    // Count cached images
    const imagesCacheDir = path.join(process.cwd(), 'public', 'cached-images');
    let cachedImagesCount = 0;
    
    if (fs.existsSync(imagesCacheDir)) {
      const files = fs.readdirSync(imagesCacheDir);
      cachedImagesCount = files.filter(file => 
        file.endsWith('.jpg') || file.endsWith('.jpeg') || file.endsWith('.png') || file.endsWith('.webp')
      ).length;
    }
    
    // Calculate total photos from cached data
    let totalPhotos = 0;
    if (cachedData?.photos) {
      totalPhotos = Object.values(cachedData.photos).reduce((sum, photoArray) => sum + photoArray.length, 0);
    }
    
    return NextResponse.json({
      cacheValid: isValid,
      lastUpdated: cachedData?.metadata?.lastUpdated || null,
      propertiesCount: cachedData?.properties?.length || 0,
      photosCount: totalPhotos,
      cachedImagesCount,
      geocodingCacheCount: Object.keys(geocodingCache).length,
      geocodingAddresses: Object.keys(geocodingCache),
      amenitiesCount: cachedData?.amenities ? Object.keys(cachedData.amenities).length : 0
    });
  } catch (error) {
    console.error('Error checking cache status:', error);
    return NextResponse.json({
      error: 'Failed to check cache status',
      message: process.env.NODE_ENV === 'development' ? (error instanceof Error ? error.message : 'Unknown error') : undefined
    }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!(await requireStaff(request))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { action } = await request.json();
    
    if (action === 'refresh') {
      // Trigger cache refresh by calling the properties API
      const response = await fetch(`${process.env.NEXTAUTH_URL || 'http://localhost:3000'}/api/properties`);
      if (response.ok) {
        return NextResponse.json({ message: 'Cache refreshed successfully' });
      } else {
        throw new Error('Failed to refresh cache');
      }
    }
    
    if (action === 'clear') {
      // Clear server-side cache files
      const cacheDir = path.join(process.cwd(), '.cache');
      const imagesCacheDir = path.join(process.cwd(), 'public', 'cached-images');
      
      let clearedFiles = 0;
      let clearedImages = 0;
      
      // Clear cache directory
      if (fs.existsSync(cacheDir)) {
        const files = fs.readdirSync(cacheDir);
        for (const file of files) {
          if (file.endsWith('.json')) {
            fs.unlinkSync(path.join(cacheDir, file));
            clearedFiles++;
          }
        }
      }
      
      // Clear cached images
      if (fs.existsSync(imagesCacheDir)) {
        const files = fs.readdirSync(imagesCacheDir);
        for (const file of files) {
          if (file.endsWith('.jpg') || file.endsWith('.jpeg') || file.endsWith('.png') || file.endsWith('.webp')) {
            fs.unlinkSync(path.join(imagesCacheDir, file));
            clearedImages++;
          }
        }
      }
      
      return NextResponse.json({ 
        message: clearedFiles === 0 && clearedImages === 0 ? 'Cache already empty' : 'Cache cleared successfully',
        clearedFiles,
        clearedImages
      });
    }
    
    return NextResponse.json(
      { error: 'Invalid action. Use "refresh" or "clear"' },
      { status: 400 }
    );
  } catch (error) {
    console.error('Error managing cache:', error);
    return NextResponse.json(
      { error: 'Failed to manage cache' },
      { status: 500 }
    );
  }
} 