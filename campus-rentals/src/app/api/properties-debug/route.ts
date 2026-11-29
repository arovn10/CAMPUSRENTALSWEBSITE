import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { 
  isCacheValid, 
  loadDataFromCache 
} from '@/utils/serverCache';
import { 
  fetchProperties as originalFetchProperties
} from '@/utils/api';

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request);
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.log('=== PROPERTIES DEBUG ===');
    
    // Get cached data
    if (isCacheValid()) {
      const cachedData = loadDataFromCache();
      if (cachedData) {
        console.log('Using cached data');
        console.log(`Properties count: ${cachedData.properties.length}`);
        
        // Log first few properties with their school values
        cachedData.properties.slice(0, 3).forEach((prop, index) => {
          console.log(`Property ${index + 1}:`, {
            id: prop.property_id,
            name: prop.name,
            school: prop.school,
            address: prop.address
          });
        });
        
        return NextResponse.json({
          source: 'cache',
          count: cachedData.properties.length,
          properties: cachedData.properties.map(p => ({
            property_id: p.property_id,
            name: p.name,
            school: p.school,
            address: p.address,
            bedrooms: p.bedrooms,
            price: p.price
          }))
        });
      }
    }
    
    // Fallback to original API
    console.log('Using original API');
    const properties = await originalFetchProperties();
    console.log(`Original API properties count: ${properties.length}`);
    
    return NextResponse.json({
      source: 'original_api',
      count: properties.length,
      properties: properties.map(p => ({
        property_id: p.property_id,
        name: p.name,
        school: p.school,
        address: p.address,
        bedrooms: p.bedrooms,
        price: p.price
      }))
    });
    
  } catch (error) {
    console.error('Properties debug error:', error);
    return NextResponse.json({
      error: 'Debug failed',
      message: process.env.NODE_ENV === 'development' ? (error instanceof Error ? error.message : 'Unknown error') : undefined
    }, { status: 500 });
  }
} 